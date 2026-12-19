import { SqliteDatabase } from '../../db/sqliteCompat';

export interface CaptionTemplateVars {
  product_name?: string;
  brand_name?: string;
  keyword?: string;
  discount_code?: string;
  product_link?: string;
  username?: string;
}

export function renderCaptionVariables(
  text: string,
  vars: CaptionTemplateVars
): string {
  return text
    .replace(/\{\{\s*product_name\s*\}\}/gi, vars.product_name || '')
    .replace(/\{\{\s*brand_name\s*\}\}/gi, vars.brand_name || 'Vilena')
    .replace(/\{\{\s*keyword\s*\}\}/gi, vars.keyword || '')
    .replace(/\{\{\s*discount_code\s*\}\}/gi, vars.discount_code || '')
    .replace(/\{\{\s*product_link\s*\}\}/gi, vars.product_link || '')
    .replace(/\{\{\s*username\s*\}\}/gi, vars.username || '');
}

export function parseCaptionBulkText(rawText: string): string[] {
  return rawText
    .split(/\r?\n---\r?\n|\r?\n\r?\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Extracts quoted / explicit comment trigger keywords from a caption string
 * e.g. `Comment "TRIM" for the link` -> ['TRIM']
 */
export function extractKeywordsFromCaption(caption: string): string[] {
  const found = new Set<string>();
  const quoted = caption.matchAll(/comment\s+["'“”]([A-Za-z0-9_]+)["'“”]/gi);
  for (const m of quoted) {
    if (m[1]) found.add(m[1].toUpperCase());
  }
  const bare = caption.matchAll(/comment\s+([A-Z]{2,20})\b/g);
  for (const m of bare) {
    if (m[1]) found.add(m[1].toUpperCase());
  }
  return Array.from(found);
}

export class CaptionService {
  constructor(private readonly db: SqliteDatabase) {}

  listPools(accountId: number): Array<Record<string, unknown>> {
    return this.db
      .prepare(
        `SELECT cp.*, p.name as product_name, a.name as automation_name,
          (SELECT COUNT(*) FROM captions c WHERE c.pool_id = cp.id) as caption_count
         FROM caption_pools cp
         LEFT JOIN products p ON p.id = cp.product_id
         LEFT JOIN automations a ON a.id = cp.automation_id
         WHERE cp.account_id = ?
         ORDER BY cp.updated_at DESC, cp.id DESC`
      )
      .all(accountId) as Array<Record<string, unknown>>;
  }

  createPool(input: {
    accountId: number;
    name: string;
    folderName?: string;
    productId?: number | null;
    automationId?: number | null;
    rotationMode?: 'sequential' | 'random' | 'avoid_recent';
  }): Record<string, unknown> {
    const res = this.db
      .prepare(
        `INSERT INTO caption_pools (account_id, name, folder_name, product_id, automation_id, rotation_mode)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.accountId,
        input.name.trim(),
        input.folderName || 'General',
        input.productId ?? null,
        input.automationId ?? null,
        input.rotationMode || 'sequential'
      );
    return this.db
      .prepare('SELECT * FROM caption_pools WHERE id = ?')
      .get(Number(res.lastInsertRowid)) as Record<string, unknown>;
  }

  deletePool(accountId: number, poolId: number): boolean {
    const res = this.db
      .prepare('DELETE FROM caption_pools WHERE id = ? AND account_id = ?')
      .run(poolId, accountId);
    return res.changes > 0;
  }

  listCaptions(accountId: number, poolId?: number): Array<Record<string, unknown>> {
    if (poolId) {
      return this.db
        .prepare(
          'SELECT * FROM captions WHERE account_id = ? AND pool_id = ? ORDER BY id ASC'
        )
        .all(accountId, poolId) as Array<Record<string, unknown>>;
    }
    return this.db
      .prepare(
        `SELECT c.*, cp.name as pool_name
         FROM captions c
         JOIN caption_pools cp ON cp.id = c.pool_id
         WHERE c.account_id = ?
         ORDER BY c.id DESC`
      )
      .all(accountId) as Array<Record<string, unknown>>;
  }

  importBulkToPool(
    accountId: number,
    poolId: number,
    rawText: string,
    hashtags = ''
  ): { added: number; warnings: string[] } {
    const pool = this.db
      .prepare('SELECT * FROM caption_pools WHERE id = ? AND account_id = ?')
      .get(poolId, accountId);
    if (!pool) throw new Error('Caption pool not found');

    const parts = parseCaptionBulkText(rawText);
    const warnings = this.detectKeywordWarnings(accountId, parts);

    const tx = this.db.transaction(() => {
      const stmt = this.db.prepare(
        'INSERT INTO captions (pool_id, account_id, body, hashtags) VALUES (?, ?, ?, ?)'
      );
      for (const body of parts) {
        stmt.run(poolId, accountId, body, hashtags);
      }
      this.db
        .prepare("UPDATE caption_pools SET updated_at = datetime('now') WHERE id = ?")
        .run(poolId);
    });
    tx();
    return { added: parts.length, warnings };
  }

  updateCaption(
    accountId: number,
    captionId: number,
    patch: { body?: string; hashtags?: string; isFavorite?: boolean }
  ): boolean {
    const res = this.db
      .prepare(
        `UPDATE captions SET
          body = COALESCE(?, body),
          hashtags = COALESCE(?, hashtags),
          is_favorite = COALESCE(?, is_favorite)
         WHERE id = ? AND account_id = ?`
      )
      .run(
        patch.body ?? null,
        patch.hashtags ?? null,
        patch.isFavorite !== undefined ? (patch.isFavorite ? 1 : 0) : null,
        captionId,
        accountId
      );
    return res.changes > 0;
  }

  deleteCaption(accountId: number, captionId: number): boolean {
    const res = this.db
      .prepare('DELETE FROM captions WHERE id = ? AND account_id = ?')
      .run(captionId, accountId);
    return res.changes > 0;
  }

  /**
   * Checks whether any referenced caption CTA keyword lacks an active Comment automation on this account.
   */
  detectKeywordWarnings(accountId: number, captions: string[]): string[] {
    const triggers = this.db
      .prepare(
        `SELECT t.keywords_json
         FROM automation_triggers t
         JOIN automations a ON a.id = t.automation_id
         WHERE a.account_id = ? AND a.status = 'active' AND t.trigger_type IN ('comment','live_comment')`
      )
      .all(accountId) as Array<{ keywords_json: string }>;

    const activeKeywords = new Set<string>();
    for (const tr of triggers) {
      try {
        const arr = JSON.parse(tr.keywords_json) as string[];
        for (const k of arr) activeKeywords.add(k.trim().toUpperCase());
      } catch {
        // ignore
      }
    }

    const missing = new Set<string>();
    for (const cap of captions) {
      for (const kw of extractKeywordsFromCaption(cap)) {
        if (!activeKeywords.has(kw)) missing.add(kw);
      }
    }

    return Array.from(missing).map(
      (kw) =>
        `Caption references keyword "${kw}" but no active Comment-to-DM automation on this account is listening for "${kw}".`
    );
  }
}
