import fs from 'fs';
import path from 'path';
import { SqliteDatabase } from '../../db/sqliteCompat';
import { createVerifiedBackup } from '../../db/migrate';
import { PublishingService } from '../publishing/publishingService';
import { WebhookService } from '../webhooks/webhookService';
import { AccountService } from '../accounts/accountService';
import { AutomationEngine } from '../automation/automationEngine';
import { logger } from '../../utils/logger';

export class WorkerRunner {
  private timers: NodeJS.Timeout[] = [];
  private isRunning = false;

  constructor(
    private readonly db: SqliteDatabase,
    private readonly backupDir: string,
    private readonly publishing: PublishingService,
    private readonly webhooks: WebhookService,
    private readonly accounts: AccountService,
    private readonly automation: AutomationEngine
  ) {}

  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;

    // 1. Publishing scheduler tick (every 15 seconds)
    this.timers.push(
      setInterval(() => {
        void this.publishing.tick();
      }, 15_000)
    );

    // 2. Webhook & delayed automation job runner (every 5 seconds)
    this.timers.push(
      setInterval(() => {
        void this.runBackgroundJobsTick();
      }, 5_000)
    );

    // 3. Token lifecycle auto-refresh (every 6 hours)
    this.timers.push(
      setInterval(() => {
        void this.accounts.refreshEligibleTokens();
      }, 6 * 3_600_000)
    );

    // 4. Daily verified backup + 30-day log prune (every 24 hours)
    this.timers.push(
      setInterval(() => {
        void this.runDailyMaintenance();
      }, 24 * 3_600_000)
    );

    void this.runDailyMaintenance();
    logger.info('[worker] Background workers started (15s scheduler, 5s jobs/webhooks, 6h token refresh)');
  }

  async runBackgroundJobsTick(): Promise<void> {
    if (!this.isRunning) return;
    try {
      await this.webhooks.processPendingEvents(25);
    } catch (err) {
      logger.error(`[worker] Webhook tick error: ${(err as Error).message}`);
    }

    // Claim due delayed automation jobs atomically
    const nowIso = new Date().toISOString();
    const dueJobs = this.db
      .prepare(
        `SELECT * FROM background_jobs
         WHERE status = 'pending' AND run_at_utc <= ?
         ORDER BY run_at_utc ASC LIMIT 20`
      )
      .all(nowIso) as Array<{
      id: string;
      job_type: string;
      payload_json: string;
      attempts: number;
    }>;

    for (const job of dueJobs) {
      const claimed = this.db
        .prepare(
          "UPDATE background_jobs SET status = 'running', attempts = attempts + 1, updated_at = datetime('now') WHERE id = ? AND status = 'pending'"
        )
        .run(job.id);
      if (!claimed.changes) continue;

      try {
        const payload = JSON.parse(job.payload_json) as Record<string, unknown>;
        if (job.job_type === 'resume_automation_session' && payload.sessionId) {
          await this.automation.resumeDelayedSession(String(payload.sessionId));
        }
        this.db
          .prepare("UPDATE background_jobs SET status = 'completed', updated_at = datetime('now') WHERE id = ?")
          .run(job.id);
      } catch (err) {
        this.db
          .prepare(
            "UPDATE background_jobs SET status = 'failed', last_error = ?, updated_at = datetime('now') WHERE id = ?"
          )
          .run((err as Error).message, job.id);
      }
    }
  }

  async runDailyMaintenance(): Promise<void> {
    try {
      const today = new Date().toISOString().slice(0, 10);
      const dailyFile = path.join(this.backupDir, `postqueue-${today}.db`);
      if (!fs.existsSync(dailyFile)) {
        await createVerifiedBackup(this.db, this.backupDir, 'postqueue');
      }
      this.db
        .prepare("DELETE FROM activity_logs WHERE created_at < datetime('now', '-30 days')")
        .run();
      this.db
        .prepare("DELETE FROM webhook_events WHERE status = 'processed' AND processed_at < datetime('now', '-30 days')")
        .run();
    } catch (err) {
      logger.warn(`[worker] Daily maintenance warning: ${(err as Error).message}`);
    }
  }

  async stop(): Promise<void> {
    this.isRunning = false;
    this.publishing.setShuttingDown(true);
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }
}
