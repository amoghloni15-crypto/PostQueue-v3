import { SqliteDatabase } from '../../db/sqliteCompat';
import crypto from 'crypto';
import { config, OverduePostPolicy } from '../../config/env';
import { getInstagramClient, InstagramApiError } from '../../integrations/instagramClient';
import { AccountService } from '../accounts/accountService';
import { NotificationService } from '../notifications/notificationService';
import { logger } from '../../utils/logger';

export const MAX_PUBLISH_ATTEMPTS = 4;
// All delays are reachable: attempt 1 -> +30s, attempt 2 -> +2m, attempt 3 -> +5m, attempt 4 -> permanent fail
export const RETRY_DELAYS_MS = [30_000, 120_000, 300_000];
export const POLL_SCHEDULE_MS = [5000, 10000, 20000, 30000, 40000, 60000, 60000, 60000, 60000, 60000];

export interface ScheduledPostRow {
  id: string;
  account_id: number;
  batch_id: string | null;
  media_id: string | null;
  automation_id: number | null;
  product_id: number | null;
  name: string;
  cloudinary_url: string | null;
  caption: string;
  hashtags: string;
  scheduled_date: string | null;
  scheduled_time: string;
  timezone: string;
  scheduled_at_utc: string | null;
  post_type: 'reel' | 'feed';
  status: string;
  retry_count: number;
  retry_after_utc: string | null;
  publishing_started_at: string | null;
  ig_container_id: string | null;
  ig_post_id: string | null;
  ig_permalink: string | null;
  error: string | null;
  failure_type: string | null;
  lease_owner: string | null;
  lease_expires_at: string | null;
  posted_at: string | null;
  created_at: string;
}

export type FailureClass = 'auth' | 'rate_limit' | 'transient' | 'permanent' | 'uncertain';

export function classifyInstagramError(
  err?: InstagramApiError,
  uncertain = false
): FailureClass {
  if (uncertain) return 'uncertain';
  if (!err) return 'transient';
  const msg = (err.message || '').toLowerCase();
  if (
    err.code === 190 ||
    err.statusCode === 401 ||
    /expired|revoked|invalid oauth|permissions error/i.test(msg)
  ) {
    return 'auth';
  }
  if (
    err.code === 4 ||
    err.code === 17 ||
    err.code === 32 ||
    err.code === 613 ||
    err.statusCode === 429 ||
    /rate limit|too many calls/i.test(msg)
  ) {
    return 'rate_limit';
  }
  if (
    err.statusCode &&
    err.statusCode >= 400 &&
    err.statusCode < 500 &&
    err.statusCode !== 408 &&
    err.statusCode !== 429
  ) {
    return 'permanent';
  }
  return 'transient';
}

export class PublishingService {
  readonly workerId = `worker_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
  private readonly activePostIds = new Set<string>();
  private readonly activeAccounts = new Set<number>();
  private isShuttingDown = false;
  private lastHeartbeat = Date.now();
  private pollSchedule = POLL_SCHEDULE_MS;

  constructor(
    private readonly db: SqliteDatabase,
    private readonly accounts: AccountService,
    private readonly notifications: NotificationService,
    opts?: { pollScheduleMs?: number[] }
  ) {
    if (opts?.pollScheduleMs) {
      this.pollSchedule = opts.pollScheduleMs;
    }
  }

  getLastHeartbeat(): number {
    return this.lastHeartbeat;
  }

  getActiveCount(): number {
    return this.activePostIds.size;
  }

  setShuttingDown(flag: boolean): void {
    this.isShuttingDown = flag;
  }

  /**
   * Claims due scheduled posts fairly across accounts — ONLY for active, connected, unpaused accounts!
   * Disabled or paused accounts NEVER consume retry attempts.
   */
  claimDuePosts(maxTotal = 3): ScheduledPostRow[] {
    if (this.isShuttingDown) return [];
    const nowIso = new Date().toISOString();
    const leaseExpiresIso = new Date(Date.now() + 12 * 60_000).toISOString();

    const candidates = this.db
      .prepare(
        `SELECT sp.*
         FROM scheduled_posts sp
         JOIN instagram_accounts a ON a.id = sp.account_id
         WHERE sp.status = 'scheduled'
           AND a.is_active = 1
           AND a.publishing_paused = 0
           AND a.connection_status = 'connected'
           AND sp.scheduled_at_utc IS NOT NULL
           AND sp.scheduled_at_utc <= ?
           AND (sp.retry_after_utc IS NULL OR sp.retry_after_utc <= ?)
           AND (sp.lease_owner IS NULL OR sp.lease_expires_at < ?)
         ORDER BY sp.scheduled_at_utc ASC`
      )
      .all(nowIso, nowIso, nowIso) as ScheduledPostRow[];

    const claimed: ScheduledPostRow[] = [];
    const claimStmt = this.db.prepare(
      `UPDATE scheduled_posts
       SET status = 'publishing',
           publishing_started_at = ?,
           lease_owner = ?,
           lease_expires_at = ?,
           updated_at = datetime('now')
       WHERE id = ? AND status = 'scheduled' AND (lease_owner IS NULL OR lease_expires_at < ?)`
    );

    const claimTx = this.db.transaction(() => {
      for (const c of candidates) {
        if (claimed.length >= maxTotal) break;
        if (this.activePostIds.has(c.id) || this.activeAccounts.has(c.account_id)) continue;
        const res = claimStmt.run(nowIso, this.workerId, leaseExpiresIso, c.id, nowIso);
        if (res.changes > 0) {
          claimed.push({
            ...c,
            status: 'publishing',
            publishing_started_at: nowIso,
            lease_owner: this.workerId,
            lease_expires_at: leaseExpiresIso,
          });
        }
      }
    });
    claimTx();
    return claimed;
  }

  /**
   * Manual "Post now" routed through the centralized publishing queue!
   */
  async triggerManualPublish(postId: string): Promise<{ ok: boolean; message?: string; error?: string }> {
    const post = this.db
      .prepare('SELECT * FROM scheduled_posts WHERE id = ?')
      .get(postId) as ScheduledPostRow | undefined;
    if (!post) return { ok: false, error: 'Scheduled post not found' };
    if (post.status === 'publishing' || this.activePostIds.has(postId)) {
      return { ok: false, error: 'Post is already publishing' };
    }
    const acct = this.accounts.getRawAccount(post.account_id);
    if (!acct || !acct.is_active) {
      return { ok: false, error: 'Instagram account is inactive' };
    }
    if (acct.publishing_paused) {
      return { ok: false, error: `Publishing is paused for @${acct.username}` };
    }
    const nowIso = new Date().toISOString();
    const leaseExpiresIso = new Date(Date.now() + 12 * 60_000).toISOString();
    const res = this.db
      .prepare(
        `UPDATE scheduled_posts
         SET status = 'publishing', publishing_started_at = ?, lease_owner = ?,
             lease_expires_at = ?, error = NULL, updated_at = datetime('now')
         WHERE id = ? AND status != 'publishing'`
      )
      .run(nowIso, this.workerId, leaseExpiresIso, postId);
    if (res.changes === 0) return { ok: false, error: 'Could not claim post' };

    const fresh = this.db
      .prepare('SELECT * FROM scheduled_posts WHERE id = ?')
      .get(postId) as ScheduledPostRow;

    void this.processPost(fresh);
    return {
      ok: true,
      message: `Publishing started for @${acct.username}`,
    };
  }

  async tick(): Promise<number> {
    this.lastHeartbeat = Date.now();
    if (this.isShuttingDown) return 0;

    const claimed = this.claimDuePosts(3);
    for (const item of claimed) {
      void this.processPost(item);
    }
    return claimed.length;
  }

  async processPost(item: ScheduledPostRow): Promise<{ ok: boolean; mediaId?: string; status: string }> {
    this.activePostIds.add(item.id);
    this.activeAccounts.add(item.account_id);

    const acct = this.accounts.getRawAccount(item.account_id);
    const handle = acct ? `@${acct.username}` : `account#${item.account_id}`;
    const token = this.accounts.getDecryptedToken(item.account_id);

    if (!acct || !acct.is_active || acct.publishing_paused || !token) {
      // Do NOT burn retry_count when account is disabled/paused/missing token!
      this.db
        .prepare(
          `UPDATE scheduled_posts
           SET status = 'paused', failure_type = 'auth', lease_owner = NULL, lease_expires_at = NULL,
               error = ?, updated_at = datetime('now')
           WHERE id = ?`
        )
        .run('Account paused, inactive, or missing token — publishing paused safely', item.id);
      this.activePostIds.delete(item.id);
      this.activeAccounts.delete(item.account_id);
      return { ok: false, status: 'paused' };
    }

    if (!item.cloudinary_url) {
      this.db
        .prepare(
          `UPDATE scheduled_posts
           SET status = 'failed', failure_type = 'permanent', lease_owner = NULL, lease_expires_at = NULL,
               error = 'No video URL attached', updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(item.id);
      this.activePostIds.delete(item.id);
      this.activeAccounts.delete(item.account_id);
      return { ok: false, status: 'failed' };
    }

    const attemptNo = (item.retry_count || 0) + 1;
    const attemptRes = this.db
      .prepare(
        `INSERT INTO publishing_attempts (scheduled_post_id, account_id, attempt_no, ig_container_id, status)
         VALUES (?, ?, ?, ?, 'started')`
      )
      .run(item.id, item.account_id, attemptNo, item.ig_container_id || null);
    const attemptId = Number(attemptRes.lastInsertRowid);

    const ig = getInstagramClient();
    const fullCaption = [item.caption, item.hashtags].filter(Boolean).join('\n\n');

    try {
      // Step 1: Reuse existing container if we already have one (e.g., from uncertain outcome), else create!
      let containerId = item.ig_container_id;
      if (containerId) {
        const check = await ig.getContainerStatus(containerId, token);
        if (check.ok && check.statusCode === 'PUBLISHED') {
          // Already published on Instagram — reconcile instead of reposting!
          await this.finalizeSuccess(item, acct.ig_user_id, token, containerId, attemptId, attemptNo);
          return { ok: true, status: 'posted' };
        }
        if (!check.ok || check.statusCode === 'ERROR' || check.statusCode === 'EXPIRED') {
          containerId = null;
        }
      }

      if (!containerId) {
        const createRes = await ig.createMediaContainer(acct.ig_user_id, token, {
          mediaType: item.post_type === 'feed' ? 'VIDEO' : 'REELS',
          videoUrl: item.cloudinary_url,
          caption: fullCaption,
        });
        if (!createRes.ok || !createRes.containerId) {
          return await this.handleFailure(
            item,
            acct,
            attemptId,
            attemptNo,
            classifyInstagramError(createRes.error),
            createRes.error?.message || 'Container creation failed',
            null
          );
        }
        containerId = createRes.containerId;
        this.db
          .prepare(
            `UPDATE scheduled_posts SET ig_container_id = ?, lease_expires_at = ?, updated_at = datetime('now') WHERE id = ?`
          )
          .run(containerId, new Date(Date.now() + 12 * 60_000).toISOString(), item.id);
      }

      // Step 2: Poll processing status
      let ready = false;
      for (let i = 0; i < this.pollSchedule.length; i++) {
        if (this.isShuttingDown) {
          // Leave in publishing with containerId intact for crash/restart recovery!
          this.db
            .prepare("UPDATE scheduled_posts SET lease_owner = NULL, lease_expires_at = NULL WHERE id = ?")
            .run(item.id);
          return { ok: false, status: 'interrupted' };
        }
        await sleep(this.pollSchedule[i]);

        // Renew heartbeat lease
        this.db
          .prepare('UPDATE scheduled_posts SET lease_expires_at = ? WHERE id = ?')
          .run(new Date(Date.now() + 5 * 60_000).toISOString(), item.id);

        const st = await ig.getContainerStatus(containerId, token);
        if (!st.ok) continue;

        if (st.statusCode === 'FINISHED') {
          ready = true;
          break;
        }
        if (st.statusCode === 'PUBLISHED') {
          await this.finalizeSuccess(item, acct.ig_user_id, token, containerId, attemptId, attemptNo);
          return { ok: true, status: 'posted' };
        }
        if (st.statusCode === 'ERROR' || st.statusCode === 'EXPIRED') {
          return await this.handleFailure(
            item,
            acct,
            attemptId,
            attemptNo,
            'transient',
            `Container ${st.statusCode}: ${st.status || 'rejected'}`,
            null // clear expired/errored container so next retry creates a fresh one
          );
        }
      }

      if (!ready) {
        return await this.handleFailure(
          item,
          acct,
          attemptId,
          attemptNo,
          'transient',
          'Video container processing timed out',
          containerId
        );
      }

      // Step 3: Publish container
      const pubRes = await ig.publishContainer(acct.ig_user_id, token, containerId);
      if (pubRes.ok && pubRes.mediaId) {
        await this.finalizeSuccess(
          item,
          acct.ig_user_id,
          token,
          pubRes.mediaId,
          attemptId,
          attemptNo,
          containerId
        );
        return { ok: true, mediaId: pubRes.mediaId, status: 'posted' };
      }

      const failClass = classifyInstagramError(pubRes.error, pubRes.uncertain);
      if (failClass === 'uncertain') {
        // Reconcile container status immediately before ever retrying
        const check = await ig.getContainerStatus(containerId, token);
        if (check.ok && check.statusCode === 'PUBLISHED') {
          await this.finalizeSuccess(item, acct.ig_user_id, token, containerId, attemptId, attemptNo);
          return { ok: true, status: 'posted' };
        }
        // Mark needs_review with container preserved — NEVER blindly repost!
        this.db
          .prepare(
            `UPDATE scheduled_posts
             SET status = 'needs_review', failure_type = 'uncertain',
                 ig_container_id = ?, lease_owner = NULL, lease_expires_at = NULL,
                 error = ?, updated_at = datetime('now')
             WHERE id = ?`
          )
          .run(
            containerId,
            `Uncertain publish outcome (${pubRes.error?.message || 'network timeout'}). Check Instagram before retrying to prevent duplicate post.`,
            item.id
          );
        this.db
          .prepare(
            "UPDATE publishing_attempts SET status = 'uncertain', error_message = ?, finished_at = datetime('now') WHERE id = ?"
          )
          .run(pubRes.error?.message || 'Uncertain publish outcome', attemptId);
        await this.notifications.notify({
          accountId: item.account_id,
          category: 'publishing_failure',
          severity: 'warning',
          title: `Needs review: uncertain publish for ${handle}`,
          body: `${item.name} received an uncertain response during media_publish. Post was paused for review instead of blindly reposting.`,
          groupKey: `uncertain_${item.id}`,
        });
        return { ok: false, status: 'needs_review' };
      }

      return await this.handleFailure(
        item,
        acct,
        attemptId,
        attemptNo,
        failClass,
        pubRes.error?.message || 'Publish failed',
        containerId
      );
    } finally {
      this.activePostIds.delete(item.id);
      this.activeAccounts.delete(item.account_id);
    }
  }

  private async finalizeSuccess(
    item: ScheduledPostRow,
    _igUserId: string,
    token: string,
    igMediaId: string,
    attemptId: number,
    attemptNo: number,
    containerId?: string
  ): Promise<void> {
    const ig = getInstagramClient();
    const details = await ig.getMediaDetails(igMediaId, token);
    const permalink = details.permalink || null;
    const postedAt = new Date().toISOString();

    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE scheduled_posts
           SET status = 'posted', ig_post_id = ?, ig_container_id = COALESCE(?, ig_container_id),
               ig_permalink = ?, posted_at = ?, retry_count = ?, retry_after_utc = NULL,
               error = NULL, failure_type = NULL, lease_owner = NULL, lease_expires_at = NULL,
               updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(igMediaId, containerId ?? null, permalink, postedAt, attemptNo, item.id);

      this.db
        .prepare(
          "UPDATE publishing_attempts SET status = 'posted', finished_at = datetime('now') WHERE id = ?"
        )
        .run(attemptId);

      this.db
        .prepare(
          `INSERT INTO published_media
            (account_id, scheduled_post_id, media_asset_id, ig_media_id, permalink, media_type, caption, published_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(account_id, ig_media_id) DO UPDATE SET
             permalink = COALESCE(excluded.permalink, published_media.permalink)`
        )
        .run(
          item.account_id,
          item.id,
          item.media_id,
          igMediaId,
          permalink,
          item.post_type === 'feed' ? 'VIDEO' : 'REELS',
          [item.caption, item.hashtags].filter(Boolean).join('\n\n'),
          postedAt
        );

      if (item.media_id) {
        this.db
          .prepare(
            "UPDATE media_usage SET ig_media_id = ?, outcome = 'published' WHERE scheduled_post_id = ?"
          )
          .run(igMediaId, item.id);
      }

      // Auto-attach Engagement Automation!
      const autoIdsToBind = new Set<number>();
      if (item.automation_id) autoIdsToBind.add(item.automation_id);

      // Also attach any active account automations targeting all_reels, all_posts, future_posts, or next_post
      const globalTriggers = this.db
        .prepare(
          `SELECT a.id as automation_id, t.id as trigger_id, t.target_scope
           FROM automations a
           JOIN automation_triggers t ON t.version_id = a.active_version_id
           WHERE a.account_id = ? AND a.status = 'active'
             AND t.target_scope IN ('all_posts','all_reels','future_posts','next_post')`
        )
        .all(item.account_id) as Array<{
        automation_id: number;
        trigger_id: number;
        target_scope: string;
      }>;

      for (const tr of globalTriggers) {
        if (tr.target_scope === 'all_reels' && item.post_type !== 'reel') continue;
        autoIdsToBind.add(tr.automation_id);
        if (tr.target_scope === 'next_post') {
          // Consume next_post into specific_posts
          this.db
            .prepare(
              `UPDATE automation_triggers
               SET target_scope = 'specific_posts', target_media_ids_json = ?
               WHERE id = ?`
            )
            .run(JSON.stringify([igMediaId]), tr.trigger_id);
        }
      }

      for (const autoId of autoIdsToBind) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO automation_media_assignments
              (automation_id, account_id, ig_media_id, scheduled_post_id, source)
             VALUES (?, ?, ?, ?, ?)`
          )
          .run(
            autoId,
            item.account_id,
            igMediaId,
            item.id,
            item.automation_id === autoId ? 'schedule' : 'auto_rule'
          );
      }
    });

    tx();
    logger.info(`Published Reel ${igMediaId} (${item.name})`, item.id, { permalink }, item.account_id);
  }

  private async handleFailure(
    item: ScheduledPostRow,
    acct: { id: number; username: string },
    attemptId: number,
    attemptNo: number,
    failClass: FailureClass,
    errorMessage: string,
    preserveContainerId: string | null
  ): Promise<{ ok: boolean; status: string }> {
    this.db
      .prepare(
        "UPDATE publishing_attempts SET status = 'failed', error_message = ?, finished_at = datetime('now') WHERE id = ?"
      )
      .run(errorMessage, attemptId);

    // Auth failure -> pause account publishing immediately, DO NOT burn retries
    if (failClass === 'auth') {
      this.accounts.markConnectionIssue(acct.id, 'revoked', errorMessage);
      this.accounts.pauseAccountActivity(acct.id, { publishing: true });
      this.db
        .prepare(
          `UPDATE scheduled_posts
           SET status = 'paused', failure_type = 'auth', error = ?,
               lease_owner = NULL, lease_expires_at = NULL, updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(`Auth error — reconnect Instagram: ${errorMessage}`, item.id);
      await this.notifications.notify({
        accountId: acct.id,
        category: 'token_expiry',
        severity: 'error',
        title: `Instagram auth error on @${acct.username}`,
        body: `Publishing paused safely (${errorMessage}). Reconnect Instagram to resume.`,
        groupKey: `auth_fail_${acct.id}`,
        actionUrl: '/accounts',
      });
      return { ok: false, status: 'paused' };
    }

    if (failClass === 'permanent' || attemptNo >= MAX_PUBLISH_ATTEMPTS) {
      this.db
        .prepare(
          `UPDATE scheduled_posts
           SET status = 'failed', failure_type = ?, retry_count = ?, retry_after_utc = NULL,
               ig_container_id = ?, lease_owner = NULL, lease_expires_at = NULL,
               error = ?, updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(failClass, attemptNo, preserveContainerId, errorMessage, item.id);

      await this.notifications.notify({
        accountId: acct.id,
        category: 'publishing_failure',
        severity: 'error',
        title: `Publishing failed on @${acct.username}`,
        body: `${item.name} failed after ${attemptNo} attempt(s): ${errorMessage}`,
        groupKey: `pub_fail_${acct.id}`,
      });
      return { ok: false, status: 'failed' };
    }

    const baseDelay =
      RETRY_DELAYS_MS[attemptNo - 1] || RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1];
    const multiplier = failClass === 'rate_limit' ? 3 : 1;
    const jitter = Math.floor(Math.random() * 5000);
    const retryAfterUtc = new Date(Date.now() + baseDelay * multiplier + jitter).toISOString();

    this.db
      .prepare(
        `UPDATE scheduled_posts
         SET status = 'scheduled', failure_type = ?, retry_count = ?, retry_after_utc = ?,
             ig_container_id = ?, lease_owner = NULL, lease_expires_at = NULL,
             error = ?, updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(
        failClass,
        attemptNo,
        retryAfterUtc,
        preserveContainerId,
        `Attempt ${attemptNo} failed (retrying at ${retryAfterUtc}): ${errorMessage}`,
        item.id
      );

    return { ok: false, status: 'scheduled' };
  }

  /**
   * Startup crash/restart recovery.
   * Uses `publishing_started_at` (NOT `created_at`!) and handles overdue backlog safely.
   */
  async recoverOnStartup(overduePolicy: OverduePostPolicy = config.overduePostPolicy): Promise<{
    resumedPublishing: number;
    overdueHandled: number;
  }> {
    const stuck = this.db
      .prepare("SELECT * FROM scheduled_posts WHERE status = 'publishing'")
      .all() as ScheduledPostRow[];

    let resumedPublishing = 0;
    const ig = getInstagramClient();

    for (const item of stuck) {
      const token = this.accounts.getDecryptedToken(item.account_id);
      const acct = this.accounts.getRawAccount(item.account_id);
      if (item.ig_container_id && token && acct) {
        try {
          const st = await ig.getContainerStatus(item.ig_container_id, token);
          if (st.ok && st.statusCode === 'PUBLISHED') {
            this.db
              .prepare(
                `UPDATE scheduled_posts
                 SET status = 'posted', posted_at = COALESCE(posted_at, datetime('now')),
                     lease_owner = NULL, lease_expires_at = NULL, error = NULL
                 WHERE id = ?`
              )
              .run(item.id);
            resumedPublishing++;
            continue;
          }
          if (st.ok && st.statusCode === 'FINISHED') {
            const pub = await ig.publishContainer(acct.ig_user_id, token, item.ig_container_id);
            if (pub.ok && pub.mediaId) {
              this.db
                .prepare(
                  `UPDATE scheduled_posts
                   SET status = 'posted', ig_post_id = ?, posted_at = datetime('now'),
                       lease_owner = NULL, lease_expires_at = NULL, error = NULL
                   WHERE id = ?`
                )
                .run(pub.mediaId, item.id);
              resumedPublishing++;
              continue;
            }
          }
        } catch {
          // Fall through to age check based on publishing_started_at
        }
      }

      const startedRef = item.publishing_started_at || item.created_at;
      const ageHours = (Date.now() - new Date(startedRef).getTime()) / 3_600_000;
      if (ageHours < 24) {
        this.db
          .prepare(
            `UPDATE scheduled_posts
             SET status = 'scheduled', lease_owner = NULL, lease_expires_at = NULL,
                 error = 'Recovered after server restart', updated_at = datetime('now')
             WHERE id = ?`
          )
          .run(item.id);
      } else {
        this.db
          .prepare(
            `UPDATE scheduled_posts
             SET status = 'needs_review', lease_owner = NULL, lease_expires_at = NULL,
                 error = 'Publishing stuck >24h since publishing_started_at — manual review required',
                 updated_at = datetime('now')
             WHERE id = ?`
          )
          .run(item.id);
      }
      resumedPublishing++;
    }

    // Handle overdue scheduled backlog safely so restarts don't stampede 50 Reels simultaneously
    const graceCutoff = new Date(Date.now() - config.overdueGraceMinutes * 60_000).toISOString();
    const overdue = this.db
      .prepare(
        `SELECT * FROM scheduled_posts
         WHERE status = 'scheduled' AND scheduled_at_utc IS NOT NULL AND scheduled_at_utc < ?
         ORDER BY scheduled_at_utc ASC`
      )
      .all(graceCutoff) as ScheduledPostRow[];

    let overdueHandled = 0;
    if (overdue.length > 0 && overduePolicy !== 'publish_immediately') {
      const tx = this.db.transaction(() => {
        overdue.forEach((post, idx) => {
          if (overduePolicy === 'skip') {
            this.db
              .prepare(
                "UPDATE scheduled_posts SET status = 'skipped', error = 'Skipped overdue post after downtime', updated_at = datetime('now') WHERE id = ?"
              )
              .run(post.id);
          } else if (overduePolicy === 'needs_review') {
            this.db
              .prepare(
                "UPDATE scheduled_posts SET status = 'needs_review', error = 'Overdue after downtime — review before publishing', updated_at = datetime('now') WHERE id = ?"
              )
              .run(post.id);
          } else {
            // reschedule_spaced: space by 3 minutes per post starting +1 min from now
            const spacedUtc = new Date(Date.now() + (idx + 1) * 3 * 60_000).toISOString();
            this.db
              .prepare(
                "UPDATE scheduled_posts SET scheduled_at_utc = ?, error = 'Rescheduled with spacing after downtime', updated_at = datetime('now') WHERE id = ?"
              )
              .run(spacedUtc, post.id);
          }
          overdueHandled++;
        });
      });
      tx();
    }

    return { resumedPublishing, overdueHandled };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
