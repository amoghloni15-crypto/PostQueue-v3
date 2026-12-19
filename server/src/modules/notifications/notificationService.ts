import { SqliteDatabase } from '../../db/sqliteCompat';
import { config } from '../../config/env';
import { logger } from '../../utils/logger';

export interface CreateNotificationInput {
  accountId?: number | null;
  category:
    | 'publishing_failure'
    | 'api_error'
    | 'token_expiry'
    | 'webhook_failure'
    | 'permission_change'
    | 'automation_failure'
    | 'low_inventory'
    | 'campaign_complete'
    | 'upload_failure'
    | 'human_handoff'
    | 'system';
  severity: 'info' | 'warning' | 'error' | 'success';
  title: string;
  body: string;
  groupKey?: string;
  actionUrl?: string;
}

export class NotificationService {
  constructor(private readonly db: SqliteDatabase) {}

  async notify(input: CreateNotificationInput): Promise<void> {
    // Group unread notifications with the same groupKey within 6 hours to prevent overload
    if (input.groupKey) {
      const existing = this.db
        .prepare(
          `SELECT id, body FROM notifications
           WHERE group_key = ? AND is_read = 0
             AND created_at >= datetime('now', '-6 hours')
           ORDER BY id DESC LIMIT 1`
        )
        .get(input.groupKey) as { id: number; body: string } | undefined;

      if (existing) {
        this.db
          .prepare(
            `UPDATE notifications SET title = ?, body = ?, severity = ?, created_at = datetime('now')
             WHERE id = ?`
          )
          .run(input.title, input.body, input.severity, existing.id);
        return;
      }
    }

    this.db
      .prepare(
        `INSERT INTO notifications (workspace_id, account_id, category, severity, title, body, group_key, action_url)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.accountId ?? null,
        input.category,
        input.severity,
        input.title,
        input.body,
        input.groupKey ?? null,
        input.actionUrl ?? null
      );

    if (input.severity === 'error' || input.severity === 'warning') {
      await this.dispatchExternal(`${input.title}\n${input.body}`, input.severity);
    }
  }

  async dispatchExternal(
    message: string,
    severity: 'info' | 'warning' | 'error' | 'success'
  ): Promise<void> {
    if (config.isTest) return;

    const tgToken = config.notifications.telegramBotToken;
    const tgChat = config.notifications.telegramChatId;
    if (tgToken && tgChat) {
      try {
        await fetch(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: tgChat,
            text: message,
            parse_mode: 'HTML',
          }),
        });
      } catch (err) {
        logger.warn(`Telegram dispatch failed: ${(err as Error).message}`);
      }
    }

    const discordUrl = config.notifications.discordWebhookUrl;
    if (discordUrl) {
      const colorMap = {
        success: 0x22845b,
        info: 0x174c3c,
        warning: 0xa66a15,
        error: 0xc34444,
      };
      try {
        await fetch(discordUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            embeds: [
              {
                description: message,
                color: colorMap[severity],
                timestamp: new Date().toISOString(),
                footer: { text: 'PostQueue V3' },
              },
            ],
          }),
        });
      } catch (err) {
        logger.warn(`Discord dispatch failed: ${(err as Error).message}`);
      }
    }
  }

  list(limit = 50, unreadOnly = false): Array<Record<string, unknown>> {
    const where = unreadOnly ? 'WHERE is_read = 0' : '';
    return this.db
      .prepare(
        `SELECT n.*, a.username as account_username, a.name as account_name
         FROM notifications n
         LEFT JOIN instagram_accounts a ON a.id = n.account_id
         ${where}
         ORDER BY n.created_at DESC, n.id DESC
         LIMIT ?`
      )
      .all(limit) as Array<Record<string, unknown>>;
  }

  unreadCount(): number {
    const row = this.db
      .prepare('SELECT COUNT(*) as n FROM notifications WHERE is_read = 0')
      .get() as { n: number };
    return row.n;
  }

  markRead(id: number): void {
    this.db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(id);
  }

  markAllRead(): void {
    this.db.prepare('UPDATE notifications SET is_read = 1 WHERE is_read = 0').run();
  }
}
