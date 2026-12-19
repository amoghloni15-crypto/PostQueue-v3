import { SqliteDatabase } from '../../db/sqliteCompat';
import crypto from 'crypto';
import { AccountService } from '../accounts/accountService';
import { EligibilityService } from '../eligibility/eligibilityService';
import { getInstagramClient } from '../../integrations/instagramClient';

export class InboxService {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly accounts: AccountService,
    private readonly eligibility: EligibilityService
  ) {}

  ensureConversation(accountId: number, contactId: number): number {
    const existing = this.db
      .prepare('SELECT id FROM conversations WHERE account_id = ? AND contact_id = ?')
      .get(accountId, contactId) as { id: number } | undefined;
    if (existing) return existing.id;

    const res = this.db
      .prepare(
        'INSERT INTO conversations (account_id, contact_id, status) VALUES (?, ?, \'open\')'
      )
      .run(accountId, contactId);
    return Number(res.lastInsertRowid);
  }

  recordMessage(input: {
    accountId: number;
    contactId: number;
    direction: 'inbound' | 'outbound';
    senderType: 'customer' | 'automation' | 'human' | 'system';
    messageType?: string;
    body: string;
    attachments?: Array<Record<string, unknown>>;
    externalId?: string | null;
    idempotencyKey?: string | null;
    status?: 'pending' | 'accepted' | 'failed' | 'suppressed' | 'uncertain';
    metadata?: Record<string, unknown>;
    windowExpiresAt?: string | null;
  }): { conversationId: number; messageId: number } {
    const conversationId = this.ensureConversation(input.accountId, input.contactId);

    const res = this.db
      .prepare(
        `INSERT INTO messages
          (conversation_id, account_id, contact_id, direction, sender_type, message_type,
           body, attachments_json, external_id, idempotency_key, status, metadata_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        conversationId,
        input.accountId,
        input.contactId,
        input.direction,
        input.senderType,
        input.messageType || 'text',
        input.body,
        JSON.stringify(input.attachments || []),
        input.externalId ?? null,
        input.idempotencyKey ?? null,
        input.status || 'accepted',
        JSON.stringify(input.metadata || {})
      );

    const preview = input.body.slice(0, 120);
    if (input.direction === 'inbound') {
      this.db
        .prepare(
          `UPDATE conversations
           SET unread_count = unread_count + 1,
               last_message_preview = ?,
               last_message_at = datetime('now'),
               window_expires_at = COALESCE(?, window_expires_at),
               updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(preview, input.windowExpiresAt ?? null, conversationId);
    } else {
      this.db
        .prepare(
          `UPDATE conversations
           SET last_message_preview = ?,
               last_message_at = datetime('now'),
               updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(preview, conversationId);
    }

    return { conversationId, messageId: Number(res.lastInsertRowid) };
  }

  listConversations(
    accountId: number | 'all',
    opts: { status?: string; search?: string; unreadOnly?: boolean } = {}
  ): Array<Record<string, unknown>> {
    const conds: string[] = [];
    const params: Record<string, unknown> = {};
    if (accountId !== 'all') {
      conds.push('conv.account_id = @accountId');
      params.accountId = accountId;
    }
    if (opts.status && opts.status !== 'all') {
      conds.push('conv.status = @status');
      params.status = opts.status;
    }
    if (opts.unreadOnly) {
      conds.push('conv.unread_count > 0');
    }
    if (opts.search && opts.search.trim()) {
      conds.push(
        '(c.username LIKE @search OR c.display_name LIKE @search OR conv.last_message_preview LIKE @search)'
      );
      params.search = `%${opts.search.trim()}%`;
    }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    return this.db
      .prepare(
        `SELECT conv.*,
                c.ig_scoped_user_id, c.username, c.display_name, c.avatar_url,
                c.source_keyword, c.source_ig_media_id, c.opted_out, c.messaging_window_expires_at,
                a.username as account_username, a.name as account_name
         FROM conversations conv
         JOIN contacts c ON c.id = conv.contact_id
         JOIN instagram_accounts a ON a.id = conv.account_id
         ${where}
         ORDER BY conv.last_message_at DESC
         LIMIT 200`
      )
      .all(params) as Array<Record<string, unknown>>;
  }

  getConversationDetail(
    accountId: number,
    conversationId: number
  ): { conversation: Record<string, unknown>; messages: Array<Record<string, unknown>> } | null {
    const conv = this.db
      .prepare(
        `SELECT conv.*, c.ig_scoped_user_id, c.username, c.display_name, c.avatar_url,
                c.source_keyword, c.source_ig_media_id, c.source_campaign_id,
                c.opted_out, c.messaging_window_expires_at, c.notes,
                c.first_interaction_at, c.last_interaction_at,
                auto.name as source_campaign_name
         FROM conversations conv
         JOIN contacts c ON c.id = conv.contact_id
         LEFT JOIN automations auto ON auto.id = c.source_campaign_id
         WHERE conv.id = ? AND conv.account_id = ?`
      )
      .get(conversationId, accountId) as Record<string, unknown> | undefined;

    if (!conv) return null;

    const messages = this.db
      .prepare(
        `SELECT * FROM messages WHERE conversation_id = ? AND account_id = ? ORDER BY created_at ASC, id ASC`
      )
      .all(conversationId, accountId) as Array<Record<string, unknown>>;

    const tags = (
      this.db
        .prepare('SELECT tag FROM contact_tags WHERE contact_id = ? ORDER BY tag ASC')
        .all(conv.contact_id) as Array<{ tag: string }>
    ).map((t) => t.tag);

    return {
      conversation: {
        ...conv,
        tags,
        windowOpen: Boolean(
          conv.messaging_window_expires_at &&
            new Date(String(conv.messaging_window_expires_at)).getTime() > Date.now()
        ),
      },
      messages,
    };
  }

  async sendHumanReply(
    accountId: number,
    conversationId: number,
    text: string
  ): Promise<{ ok: boolean; message?: Record<string, unknown>; error?: string }> {
    const conv = this.db
      .prepare(
        `SELECT conv.*, c.ig_scoped_user_id
         FROM conversations conv
         JOIN contacts c ON c.id = conv.contact_id
         WHERE conv.id = ? AND conv.account_id = ?`
      )
      .get(conversationId, accountId) as
      | { id: number; contact_id: number; ig_scoped_user_id: string }
      | undefined;

    if (!conv) return { ok: false, error: 'Conversation not found' };

    const decision = this.eligibility.checkOutbound({
      accountId,
      kind: 'direct_message',
      senderType: 'human',
      contactId: conv.contact_id,
      allowHumanAgentTag: true,
    });

    if (!decision.allowed) {
      return { ok: false, error: decision.reason };
    }

    const acct = this.accounts.getRawAccount(accountId)!;
    const token = this.accounts.getDecryptedToken(accountId)!;
    const ig = getInstagramClient();
    const idempotencyKey = `human_${conversationId}_${crypto.randomUUID()}`;

    const sendRes = await ig.sendDirectMessage(
      acct.ig_user_id,
      token,
      conv.ig_scoped_user_id,
      { text },
      decision.useHumanAgentTag ? 'HUMAN_AGENT' : undefined
    );

    const status = sendRes.ok
      ? 'accepted'
      : sendRes.uncertain
      ? 'uncertain'
      : 'failed';

    const rec = this.recordMessage({
      accountId,
      contactId: conv.contact_id,
      direction: 'outbound',
      senderType: 'human',
      messageType: 'text',
      body: text,
      externalId: sendRes.messageId || null,
      idempotencyKey,
      status,
      metadata: sendRes.error ? { error: sendRes.error.message } : {},
    });

    // When a human sends a manual reply, auto-enable human takeover so bots don't collide
    this.db
      .prepare(
        "UPDATE conversations SET human_takeover = 1, automation_paused = 1, unread_count = 0, updated_at = datetime('now') WHERE id = ?"
      )
      .run(conversationId);

    const msgRow = this.db
      .prepare('SELECT * FROM messages WHERE id = ?')
      .get(rec.messageId) as Record<string, unknown>;

    if (!sendRes.ok) {
      return {
        ok: false,
        message: msgRow,
        error: sendRes.error?.message || 'Instagram rejected message',
      };
    }

    return { ok: true, message: msgRow };
  }

  updateConversation(
    accountId: number,
    conversationId: number,
    patch: {
      status?: 'open' | 'pending' | 'resolved';
      unreadCount?: number;
      humanTakeover?: boolean;
      automationPaused?: boolean;
      assignedToUserId?: number | null;
    }
  ): boolean {
    const sets: string[] = ["updated_at = datetime('now')"];
    const params: unknown[] = [];

    if (patch.status) {
      sets.push('status = ?');
      params.push(patch.status);
    }
    if (patch.unreadCount !== undefined) {
      sets.push('unread_count = ?');
      params.push(patch.unreadCount);
    }
    if (patch.humanTakeover !== undefined) {
      sets.push('human_takeover = ?');
      params.push(patch.humanTakeover ? 1 : 0);
    }
    if (patch.automationPaused !== undefined) {
      sets.push('automation_paused = ?');
      params.push(patch.automationPaused ? 1 : 0);
    }
    if (patch.assignedToUserId !== undefined) {
      sets.push('assigned_to_user_id = ?');
      params.push(patch.assignedToUserId);
    }

    params.push(conversationId, accountId);
    const res = this.db
      .prepare(`UPDATE conversations SET ${sets.join(', ')} WHERE id = ? AND account_id = ?`)
      .run(...params);
    return res.changes > 0;
  }

  listTemplates(accountId: number): Array<Record<string, unknown>> {
    return this.db
      .prepare('SELECT * FROM message_templates WHERE account_id = ? ORDER BY updated_at DESC')
      .all(accountId) as Array<Record<string, unknown>>;
  }

  saveTemplate(input: {
    accountId: number;
    name: string;
    category?: string;
    body: string;
    quickReplies?: Array<Record<string, unknown>>;
    buttons?: Array<Record<string, unknown>>;
  }): Record<string, unknown> {
    const res = this.db
      .prepare(
        `INSERT INTO message_templates (account_id, name, category, body, quick_replies_json, buttons_json)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.accountId,
        input.name.trim(),
        input.category || 'general',
        input.body,
        JSON.stringify(input.quickReplies || []),
        JSON.stringify(input.buttons || [])
      );
    return this.db
      .prepare('SELECT * FROM message_templates WHERE id = ?')
      .get(Number(res.lastInsertRowid)) as Record<string, unknown>;
  }

  deleteTemplate(accountId: number, templateId: number): boolean {
    const res = this.db
      .prepare('DELETE FROM message_templates WHERE id = ? AND account_id = ?')
      .run(templateId, accountId);
    return res.changes > 0;
  }
}
