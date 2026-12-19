import { SqliteDatabase } from '../../db/sqliteCompat';
import crypto from 'crypto';
import { config } from '../../config/env';
import { verifyHmacSha256Signature } from '../../utils/crypto';
import { AccountService } from '../accounts/accountService';
import { AutomationEngine, InboundAutomationEvent } from '../automation/automationEngine';
import { logger } from '../../utils/logger';

export class WebhookService {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly accounts: AccountService,
    private readonly automation: AutomationEngine
  ) {}

  verifyChallenge(query: Record<string, unknown>): { ok: boolean; challenge?: string } {
    const mode = query['hub.mode'];
    const token = query['hub.verify_token'];
    const challenge = query['hub.challenge'];
    if (
      mode === 'subscribe' &&
      token === config.instagram.webhookVerifyToken &&
      typeof challenge === 'string'
    ) {
      return { ok: true, challenge };
    }
    return { ok: false };
  }

  verifySignature(rawBody: Buffer, signatureHeader: string | undefined): boolean {
    const secret =
      process.env.META_APP_SECRET ||
      process.env.INSTAGRAM_APP_SECRET ||
      config.instagram.metaAppSecret ||
      config.instagram.appSecret;
    if (!secret) {
      // Only allow unsigned payloads in explicit test mode when no secret is set
      return config.isTest;
    }
    return verifyHmacSha256Signature(rawBody, signatureHeader, secret);
  }

  /**
   * Accepts a Meta Instagram webhook payload fast & durably.
   * Deduplicates repeated webhook deliveries via deterministic `event_key`.
   */
  ingestMetaWebhook(payload: Record<string, unknown>): {
    accepted: number;
    duplicates: number;
    eventIds: number[];
  } {
    const entries = Array.isArray(payload.entry)
      ? (payload.entry as Array<Record<string, unknown>>)
      : [];
    let accepted = 0;
    let duplicates = 0;
    const eventIds: number[] = [];

    const insertStmt = this.db.prepare(
      `INSERT OR IGNORE INTO webhook_events
        (event_key, provider, account_id, ig_user_id, field, payload_json, status)
       VALUES (?, 'instagram', ?, ?, ?, ?, 'pending')`
    );

    const tx = this.db.transaction(() => {
      for (const entry of entries) {
        const igUserId = entry.id ? String(entry.id) : null;
        const account = igUserId ? this.accounts.findByIgUserId(igUserId) : null;

        // 1. Messaging webhooks (DMs, postbacks, story_reply, echo, reactions)
        if (Array.isArray(entry.messaging)) {
          for (const msgEvent of entry.messaging as Array<Record<string, unknown>>) {
            const msgObj = (msgEvent.message || {}) as Record<string, unknown>;
            const postbackObj = (msgEvent.postback || {}) as Record<string, unknown>;
            const mid =
              (msgObj.mid as string) ||
              (postbackObj.mid as string) ||
              crypto
                .createHash('sha256')
                .update(JSON.stringify(msgEvent))
                .digest('hex')
                .slice(0, 24);
            const eventKey = `ig_msg_${igUserId}_${mid}`;
            const res = insertStmt.run(
              eventKey,
              account?.id ?? null,
              igUserId,
              postbackObj.payload ? 'messaging_postbacks' : 'messages',
              JSON.stringify({ igUserId, entryTime: entry.time, messaging: msgEvent })
            );
            if (res.changes > 0) {
              accepted++;
              eventIds.push(Number(res.lastInsertRowid));
            } else {
              duplicates++;
            }
          }
        }

        // 2. Changes webhooks (comments, live_comments, mentions)
        if (Array.isArray(entry.changes)) {
          for (const ch of entry.changes as Array<Record<string, unknown>>) {
            const field = String(ch.field || 'unknown');
            const val = (ch.value || {}) as Record<string, unknown>;
            const uniqueItemId =
              (val.id as string) ||
              (val.comment_id as string) ||
              (val.media_id as string) ||
              crypto
                .createHash('sha256')
                .update(JSON.stringify(ch))
                .digest('hex')
                .slice(0, 24);
            const eventKey = `ig_chg_${field}_${igUserId}_${uniqueItemId}`;
            const res = insertStmt.run(
              eventKey,
              account?.id ?? null,
              igUserId,
              field,
              JSON.stringify({ igUserId, entryTime: entry.time, field, value: val })
            );
            if (res.changes > 0) {
              accepted++;
              eventIds.push(Number(res.lastInsertRowid));
            } else {
              duplicates++;
            }
          }
        }
      }
    });

    tx();
    return { accepted, duplicates, eventIds };
  }

  async processPendingEvents(limit = 25): Promise<{ processed: number; failed: number }> {
    const rows = this.db
      .prepare(
        `SELECT * FROM webhook_events
         WHERE status IN ('pending','failed') AND attempts < 5
         ORDER BY id ASC LIMIT ?`
      )
      .all(limit) as Array<{
      id: number;
      event_key: string;
      account_id: number | null;
      ig_user_id: string | null;
      field: string;
      payload_json: string;
      attempts: number;
    }>;

    let processed = 0;
    let failed = 0;

    for (const row of rows) {
      this.db
        .prepare("UPDATE webhook_events SET status = 'processing', attempts = attempts + 1 WHERE id = ?")
        .run(row.id);

      try {
        const parsed = JSON.parse(row.payload_json) as Record<string, unknown>;
        const acct =
          (row.account_id ? this.accounts.getRawAccount(row.account_id) : null) ||
          (row.ig_user_id ? this.accounts.findByIgUserId(row.ig_user_id) : null);

        if (!acct) {
          this.db
            .prepare(
              "UPDATE webhook_events SET status = 'ignored', error = 'No matching connected Instagram account', processed_at = datetime('now') WHERE id = ?"
            )
            .run(row.id);
          continue;
        }

        const inbound = this.normalizeEvent(acct.id, row.event_key, row.field, parsed);
        if (!inbound) {
          this.db
            .prepare(
              "UPDATE webhook_events SET status = 'ignored', processed_at = datetime('now') WHERE id = ?"
            )
            .run(row.id);
          continue;
        }

        await this.automation.processInboundEvent(inbound);
        this.db
          .prepare(
            "UPDATE webhook_events SET status = 'processed', error = NULL, processed_at = datetime('now') WHERE id = ?"
          )
          .run(row.id);
        processed++;
      } catch (err) {
        const nextStatus = row.attempts + 1 >= 5 ? 'dead_letter' : 'failed';
        this.db
          .prepare('UPDATE webhook_events SET status = ?, error = ? WHERE id = ?')
          .run(nextStatus, (err as Error).message, row.id);
        logger.error(
          `Webhook processing error (${row.event_key}): ${(err as Error).message}`,
          null,
          null,
          row.account_id
        );
        failed++;
      }
    }

    return { processed, failed };
  }

  private normalizeEvent(
    accountId: number,
    eventKey: string,
    field: string,
    parsed: Record<string, unknown>
  ): InboundAutomationEvent | null {
    if (field === 'comments' || field === 'live_comments') {
      const val = (parsed.value || {}) as Record<string, unknown>;
      const from = (val.from || {}) as Record<string, unknown>;
      const media = (val.media || {}) as Record<string, unknown>;
      if (!from.id && !from.username) return null;
      return {
        eventId: eventKey,
        accountId,
        eventType: field === 'live_comments' ? 'live_comment' : 'comment',
        senderIgsid: String(from.id || from.username),
        senderUsername: from.username ? String(from.username) : null,
        text: String(val.text || ''),
        commentId: String(val.id || val.comment_id || ''),
        igMediaId: media.id ? String(media.id) : val.media_id ? String(val.media_id) : undefined,
        mediaType: media.media_product_type ? String(media.media_product_type) : undefined,
        createdAtIso: parsed.entryTime
          ? new Date(Number(parsed.entryTime) * 1000).toISOString()
          : new Date().toISOString(),
      };
    }

    if (field === 'mentions') {
      const val = (parsed.value || {}) as Record<string, unknown>;
      return {
        eventId: eventKey,
        accountId,
        eventType: 'story_mention',
        senderIgsid: String(val.sender_id || val.user_id || 'unknown'),
        text: String(val.text || ''),
        storyId: val.media_id ? String(val.media_id) : undefined,
      };
    }

    if (field === 'messages' || field === 'messaging_postbacks') {
      const m = (parsed.messaging || {}) as Record<string, unknown>;
      const sender = (m.sender || {}) as Record<string, unknown>;
      const msg = (m.message || {}) as Record<string, unknown>;
      const postback = (m.postback || {}) as Record<string, unknown>;
      const replyTo = (msg.reply_to || {}) as Record<string, unknown>;
      const quickReply = (msg.quick_reply || {}) as Record<string, unknown>;
      const referral = (m.referral || {}) as Record<string, unknown>;

      if (!sender.id) return null;

      let eventType: InboundAutomationEvent['eventType'] = 'dm';
      if (postback.payload) eventType = 'postback';
      else if (quickReply.payload) eventType = 'quick_reply';
      else if (replyTo.story) eventType = 'story_reply';
      else if (referral.ref) eventType = 'referral';

      return {
        eventId: eventKey,
        accountId,
        eventType,
        senderIgsid: String(sender.id),
        text: String(msg.text || postback.title || ''),
        payload: String(quickReply.payload || postback.payload || referral.ref || ''),
        storyId:
          replyTo.story && typeof replyTo.story === 'object'
            ? String((replyTo.story as Record<string, unknown>).id || '')
            : undefined,
        isEcho: Boolean(msg.is_echo),
      };
    }

    return null;
  }

  listEvents(limit = 100, status?: string): Array<Record<string, unknown>> {
    if (status && status !== 'all') {
      return this.db
        .prepare('SELECT * FROM webhook_events WHERE status = ? ORDER BY id DESC LIMIT ?')
        .all(status, limit) as Array<Record<string, unknown>>;
    }
    return this.db
      .prepare('SELECT * FROM webhook_events ORDER BY id DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
  }

  async replayEvent(id: number): Promise<boolean> {
    const res = this.db
      .prepare("UPDATE webhook_events SET status = 'pending', attempts = 0, error = NULL WHERE id = ?")
      .run(id);
    if (!res.changes) return false;
    await this.processPendingEvents(5);
    return true;
  }
}
