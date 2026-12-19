import { SqliteDatabase } from '../../db/sqliteCompat';

export interface ContactRow {
  id: number;
  account_id: number;
  ig_scoped_user_id: string;
  username: string | null;
  display_name: string | null;
  avatar_url: string | null;
  first_interaction_at: string;
  last_interaction_at: string;
  source_ig_media_id: string | null;
  source_campaign_id: number | null;
  source_keyword: string | null;
  conversation_status: string;
  messaging_window_expires_at: string | null;
  opted_out: number;
  opted_out_at: string | null;
  automation_paused: number;
  notes: string;
}

export class ContactService {
  constructor(private readonly db: SqliteDatabase) {}

  /**
   * Upserts a contact strictly scoped by (accountId, igScopedUserId).
   * Never merges customers across Instagram accounts by username.
   */
  upsertFromInteraction(input: {
    accountId: number;
    igScopedUserId: string;
    username?: string | null;
    displayName?: string | null;
    avatarUrl?: string | null;
    sourceMediaId?: string | null;
    sourceCampaignId?: number | null;
    sourceKeyword?: string | null;
    opensMessagingWindow?: boolean;
  }): ContactRow {
    const windowExpires = input.opensMessagingWindow
      ? new Date(Date.now() + 24 * 3_600_000).toISOString()
      : null;

    const existing = this.db
      .prepare('SELECT * FROM contacts WHERE account_id = ? AND ig_scoped_user_id = ?')
      .get(input.accountId, input.igScopedUserId) as ContactRow | undefined;

    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO contacts
            (account_id, ig_scoped_user_id, username, display_name, avatar_url,
             source_ig_media_id, source_campaign_id, source_keyword, messaging_window_expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          input.accountId,
          input.igScopedUserId,
          input.username ?? null,
          input.displayName ?? null,
          input.avatarUrl ?? null,
          input.sourceMediaId ?? null,
          input.sourceCampaignId ?? null,
          input.sourceKeyword ?? null,
          windowExpires
        );
    } else {
      this.db
        .prepare(
          `UPDATE contacts SET
            username = COALESCE(?, username),
            display_name = COALESCE(?, display_name),
            avatar_url = COALESCE(?, avatar_url),
            source_ig_media_id = COALESCE(source_ig_media_id, ?),
            source_campaign_id = COALESCE(source_campaign_id, ?),
            source_keyword = COALESCE(source_keyword, ?),
            messaging_window_expires_at = COALESCE(?, messaging_window_expires_at),
            last_interaction_at = datetime('now'),
            updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(
          input.username ?? null,
          input.displayName ?? null,
          input.avatarUrl ?? null,
          input.sourceMediaId ?? null,
          input.sourceCampaignId ?? null,
          input.sourceKeyword ?? null,
          windowExpires,
          existing.id
        );
    }

    return this.db
      .prepare('SELECT * FROM contacts WHERE account_id = ? AND ig_scoped_user_id = ?')
      .get(input.accountId, input.igScopedUserId) as ContactRow;
  }

  addTag(accountId: number, contactId: number, tag: string): void {
    const clean = tag.trim();
    if (!clean) return;
    this.db
      .prepare(
        `INSERT OR IGNORE INTO contact_tags (account_id, contact_id, tag)
         SELECT ?, id, ? FROM contacts WHERE id = ? AND account_id = ?`
      )
      .run(accountId, clean, contactId, accountId);
  }

  removeTag(accountId: number, contactId: number, tag: string): void {
    this.db
      .prepare('DELETE FROM contact_tags WHERE account_id = ? AND contact_id = ? AND tag = ?')
      .run(accountId, contactId, tag);
  }

  setCustomField(accountId: number, contactId: number, key: string, value: string): void {
    const cleanKey = key.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
    if (!cleanKey) return;
    let field = this.db
      .prepare('SELECT id FROM custom_fields WHERE account_id = ? AND key = ?')
      .get(accountId, cleanKey) as { id: number } | undefined;
    if (!field) {
      const res = this.db
        .prepare('INSERT INTO custom_fields (account_id, key, label) VALUES (?, ?, ?)')
        .run(accountId, cleanKey, key.trim());
      field = { id: Number(res.lastInsertRowid) };
    }
    this.db
      .prepare(
        `INSERT INTO contact_custom_values (contact_id, field_id, value, updated_at)
         VALUES (?, ?, ?, datetime('now'))
         ON CONFLICT(contact_id, field_id) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
      )
      .run(contactId, field.id, value);
  }

  recordOptOut(accountId: number, contactId: number, optedOut: boolean, source = 'dm_stop'): void {
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE contacts
           SET opted_out = ?, opted_out_at = CASE WHEN ? = 1 THEN datetime('now') ELSE NULL END,
               updated_at = datetime('now')
           WHERE id = ? AND account_id = ?`
        )
        .run(optedOut ? 1 : 0, optedOut ? 1 : 0, contactId, accountId);
      this.db
        .prepare(
          `INSERT INTO contact_consents (contact_id, account_id, consent_type, granted, source)
           VALUES (?, ?, 'marketing_dm', ?, ?)`
        )
        .run(contactId, accountId, optedOut ? 0 : 1, source);
      if (optedOut) {
        this.addTag(accountId, contactId, 'Opted out');
      } else {
        this.removeTag(accountId, contactId, 'Opted out');
      }
    });
    tx();
  }

  listContacts(
    accountId: number,
    opts: { search?: string; tag?: string; segment?: string; page?: number; pageSize?: number } = {}
  ): { items: Array<Record<string, unknown>>; total: number } {
    const page = Math.max(1, opts.page || 1);
    const pageSize = Math.min(200, Math.max(1, opts.pageSize || 50));
    const offset = (page - 1) * pageSize;

    const conds = ['c.account_id = @accountId'];
    const filterParams: Record<string, unknown> = { accountId };

    if (opts.search && opts.search.trim()) {
      conds.push(
        '(c.username LIKE @search OR c.display_name LIKE @search OR c.ig_scoped_user_id LIKE @search OR c.notes LIKE @search)'
      );
      filterParams.search = `%${opts.search.trim()}%`;
    }
    if (opts.tag) {
      conds.push(
        'EXISTS (SELECT 1 FROM contact_tags ct WHERE ct.contact_id = c.id AND ct.tag = @tag)'
      );
      filterParams.tag = opts.tag;
    }
    if (opts.segment === 'opted_out') {
      conds.push('c.opted_out = 1');
    } else if (opts.segment === 'eligible') {
      conds.push("c.opted_out = 0 AND c.messaging_window_expires_at > datetime('now')");
    }

    const params: Record<string, unknown> = { ...filterParams, limit: pageSize, offset };
    const where = conds.join(' AND ');
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) as n FROM contacts c WHERE ${where}`)
      .get(filterParams) as { n: number };

    const rows = this.db
      .prepare(
        `SELECT c.*, a.name as source_campaign_name
         FROM contacts c
         LEFT JOIN automations a ON a.id = c.source_campaign_id
         WHERE ${where}
         ORDER BY c.last_interaction_at DESC
         LIMIT @limit OFFSET @offset`
      )
      .all(params) as Array<ContactRow & { source_campaign_name: string | null }>;

    const items = rows.map((c) => {
      const tags = (
        this.db
          .prepare('SELECT tag FROM contact_tags WHERE contact_id = ? ORDER BY tag ASC')
          .all(c.id) as Array<{ tag: string }>
      ).map((t) => t.tag);

      const customRows = this.db
        .prepare(
          `SELECT cf.key, cf.label, ccv.value
           FROM contact_custom_values ccv
           JOIN custom_fields cf ON cf.id = ccv.field_id
           WHERE ccv.contact_id = ?`
        )
        .all(c.id) as Array<{ key: string; label: string; value: string }>;

      const windowOpen = Boolean(
        c.messaging_window_expires_at &&
          new Date(c.messaging_window_expires_at).getTime() > Date.now()
      );

      return {
        ...c,
        optedOut: Boolean(c.opted_out),
        automationPaused: Boolean(c.automation_paused),
        windowOpen,
        tags,
        customFields: customRows,
      };
    });

    return { items, total: totalRow.n };
  }

  getContactDetail(accountId: number, contactId: number): Record<string, unknown> | null {
    const res = this.listContacts(accountId, { page: 1, pageSize: 1 });
    void res;
    const row = this.db
      .prepare(
        `SELECT c.*, a.name as source_campaign_name
         FROM contacts c
         LEFT JOIN automations a ON a.id = c.source_campaign_id
         WHERE c.id = ? AND c.account_id = ?`
      )
      .get(contactId, accountId) as (ContactRow & { source_campaign_name: string | null }) | undefined;
    if (!row) return null;

    const tags = (
      this.db
        .prepare('SELECT tag FROM contact_tags WHERE contact_id = ? ORDER BY tag ASC')
        .all(contactId) as Array<{ tag: string }>
    ).map((t) => t.tag);

    const customFields = this.db
      .prepare(
        `SELECT cf.key, cf.label, ccv.value
         FROM contact_custom_values ccv
         JOIN custom_fields cf ON cf.id = ccv.field_id
         WHERE ccv.contact_id = ?`
      )
      .all(contactId);

    const executions = this.db
      .prepare(
        `SELECT ae.*, a.name as automation_name
         FROM automation_executions ae
         JOIN automations a ON a.id = ae.automation_id
         WHERE ae.contact_id = ? AND ae.account_id = ?
         ORDER BY ae.started_at DESC LIMIT 20`
      )
      .all(contactId, accountId);

    const consents = this.db
      .prepare(
        'SELECT * FROM contact_consents WHERE contact_id = ? AND account_id = ? ORDER BY recorded_at DESC'
      )
      .all(contactId, accountId);

    return {
      ...row,
      optedOut: Boolean(row.opted_out),
      automationPaused: Boolean(row.automation_paused),
      windowOpen: Boolean(
        row.messaging_window_expires_at &&
          new Date(row.messaging_window_expires_at).getTime() > Date.now()
      ),
      tags,
      customFields,
      executions,
      consents,
    };
  }

  updateNotes(accountId: number, contactId: number, notes: string): boolean {
    const res = this.db
      .prepare(
        "UPDATE contacts SET notes = ?, updated_at = datetime('now') WHERE id = ? AND account_id = ?"
      )
      .run(notes, contactId, accountId);
    return res.changes > 0;
  }

  deleteContact(accountId: number, contactId: number): boolean {
    const res = this.db
      .prepare('DELETE FROM contacts WHERE id = ? AND account_id = ?')
      .run(contactId, accountId);
    return res.changes > 0;
  }

  exportCsv(accountId: number): string {
    const { items } = this.listContacts(accountId, { page: 1, pageSize: 5000 });
    const header = [
      'id',
      'ig_scoped_user_id',
      'username',
      'display_name',
      'source_keyword',
      'tags',
      'opted_out',
      'first_interaction_at',
      'last_interaction_at',
    ];
    const escape = (v: unknown) => {
      const s = String(v ?? '');
      return s.includes(',') || s.includes('"') || s.includes('\n')
        ? `"${s.replace(/"/g, '""')}"`
        : s;
    };
    const lines = [header.join(',')];
    for (const item of items) {
      lines.push(
        [
          item.id,
          item.ig_scoped_user_id,
          item.username,
          item.display_name,
          item.source_keyword,
          Array.isArray(item.tags) ? (item.tags as string[]).join(';') : '',
          item.optedOut ? 'true' : 'false',
          item.first_interaction_at,
          item.last_interaction_at,
        ]
          .map(escape)
          .join(',')
      );
    }
    return lines.join('\n');
  }
}
