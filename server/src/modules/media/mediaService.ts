import { SqliteDatabase } from '../../db/sqliteCompat';
import crypto from 'crypto';
import { getCloudinaryClient } from '../../integrations/cloudinaryClient';

export interface MediaAssetRow {
  id: string;
  account_id: number;
  folder_id: string | null;
  product_id: number | null;
  name: string;
  cloudinary_url: string;
  cloudinary_public_id: string | null;
  thumbnail_url: string | null;
  file_size: number | null;
  duration_sec: number | null;
  width: number | null;
  height: number | null;
  content_hash: string | null;
  is_favorite: number;
  tags_json: string;
  notes: string;
  usage_count: number;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

export class MediaService {
  constructor(private readonly db: SqliteDatabase) {}

  listFolders(accountId: number): Array<Record<string, unknown>> {
    return this.db
      .prepare(
        `SELECT f.*, p.name as product_name, a.name as automation_name,
          (SELECT COUNT(*) FROM media_assets m WHERE m.folder_id = f.id) as videoCount
         FROM media_folders f
         LEFT JOIN products p ON p.id = f.product_id
         LEFT JOIN automations a ON a.id = f.default_automation_id
         WHERE f.account_id = ?
         ORDER BY f.name ASC`
      )
      .all(accountId) as Array<Record<string, unknown>>;
  }

  upsertFolder(input: {
    id?: string;
    accountId: number;
    parentId?: string | null;
    name: string;
    color?: string;
    productId?: number | null;
    defaultAutomationId?: number | null;
  }): Record<string, unknown> {
    const id = input.id || crypto.randomUUID();
    const existing = this.db
      .prepare('SELECT * FROM media_folders WHERE id = ?')
      .get(id) as { account_id: number } | undefined;
    if (existing && existing.account_id !== input.accountId) {
      const err = new Error('Forbidden: folder belongs to another account') as Error & {
        status?: number;
      };
      err.status = 403;
      throw err;
    }

    if (existing) {
      this.db
        .prepare(
          `UPDATE media_folders
           SET name = ?, color = ?, parent_id = ?, product_id = ?, default_automation_id = ?
           WHERE id = ? AND account_id = ?`
        )
        .run(
          input.name.trim(),
          input.color || '#174C3C',
          input.parentId ?? null,
          input.productId ?? null,
          input.defaultAutomationId ?? null,
          id,
          input.accountId
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO media_folders (id, account_id, parent_id, name, color, product_id, default_automation_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.accountId,
          input.parentId ?? null,
          input.name.trim(),
          input.color || '#174C3C',
          input.productId ?? null,
          input.defaultAutomationId ?? null
        );
    }

    return this.db.prepare('SELECT * FROM media_folders WHERE id = ?').get(id) as Record<
      string,
      unknown
    >;
  }

  deleteFolder(accountId: number, folderId: string): { ok: boolean; unlinkedVideos: number } {
    const folder = this.db
      .prepare('SELECT * FROM media_folders WHERE id = ?')
      .get(folderId) as { account_id: number } | undefined;
    if (!folder) {
      const err = new Error('Folder not found') as Error & { status?: number };
      err.status = 404;
      throw err;
    }
    if (folder.account_id !== accountId) {
      const err = new Error('Forbidden') as Error & { status?: number };
      err.status = 403;
      throw err;
    }
    const countRow = this.db
      .prepare('SELECT COUNT(*) as n FROM media_assets WHERE folder_id = ?')
      .get(folderId) as { n: number };

    const tx = this.db.transaction(() => {
      this.db
        .prepare('UPDATE media_assets SET folder_id = NULL WHERE folder_id = ?')
        .run(folderId);
      this.db.prepare('DELETE FROM media_folders WHERE id = ?').run(folderId);
    });
    tx();
    return { ok: true, unlinkedVideos: countRow.n };
  }

  findDuplicate(
    accountId: number,
    contentHash?: string | null,
    name?: string,
    fileSize?: number | null
  ): MediaAssetRow | null {
    if (contentHash) {
      const byHash = this.db
        .prepare(
          'SELECT * FROM media_assets WHERE account_id = ? AND content_hash = ? LIMIT 1'
        )
        .get(accountId, contentHash) as MediaAssetRow | undefined;
      if (byHash) return byHash;
    }
    if (name && fileSize) {
      const byMeta = this.db
        .prepare(
          'SELECT * FROM media_assets WHERE account_id = ? AND name = ? AND file_size = ? LIMIT 1'
        )
        .get(accountId, name, fileSize) as MediaAssetRow | undefined;
      if (byMeta) return byMeta;
    }
    return null;
  }

  createAsset(input: {
    id?: string;
    accountId: number;
    folderId?: string | null;
    productId?: number | null;
    name: string;
    cloudinaryUrl: string;
    cloudinaryPublicId?: string | null;
    thumbnailUrl?: string | null;
    fileSize?: number | null;
    durationSec?: number | null;
    width?: number | null;
    height?: number | null;
    contentHash?: string | null;
    tags?: string[];
    notes?: string;
  }): MediaAssetRow {
    const id = input.id || crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO media_assets
          (id, account_id, folder_id, product_id, name, cloudinary_url, cloudinary_public_id,
           thumbnail_url, file_size, duration_sec, width, height, content_hash, tags_json, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.accountId,
        input.folderId ?? null,
        input.productId ?? null,
        input.name,
        input.cloudinaryUrl,
        input.cloudinaryPublicId ?? null,
        input.thumbnailUrl ?? null,
        input.fileSize ?? null,
        input.durationSec ?? null,
        input.width ?? null,
        input.height ?? null,
        input.contentHash ?? null,
        JSON.stringify(input.tags || []),
        input.notes || ''
      );
    return this.db.prepare('SELECT * FROM media_assets WHERE id = ?').get(id) as MediaAssetRow;
  }

  listAssets(
    accountId: number,
    opts: {
      filter?: string;
      folderId?: string;
      productId?: number;
      search?: string;
      sort?: string;
      page?: number;
      pageSize?: number;
    } = {}
  ): { items: Array<Record<string, unknown>>; total: number; page: number; pageSize: number } {
    const page = Math.max(1, opts.page || 1);
    const pageSize = Math.min(200, Math.max(1, opts.pageSize || 48));
    const offset = (page - 1) * pageSize;

    const conditions = ['m.account_id = @accountId'];
    const filterParams: Record<string, unknown> = { accountId };

    if (opts.folderId) {
      conditions.push('m.folder_id = @folderId');
      filterParams.folderId = opts.folderId;
    }
    if (opts.productId) {
      conditions.push('m.product_id = @productId');
      filterParams.productId = opts.productId;
    }
    if (opts.search && opts.search.trim()) {
      conditions.push('(m.name LIKE @search OR m.notes LIKE @search OR m.tags_json LIKE @search)');
      filterParams.search = `%${opts.search.trim()}%`;
    }
    const params: Record<string, unknown> = { ...filterParams, limit: pageSize, offset };

    switch (opts.filter) {
      case 'unused':
        conditions.push(
          "m.usage_count = 0 AND NOT EXISTS (SELECT 1 FROM scheduled_posts sp WHERE sp.media_id = m.id AND sp.status IN ('scheduled','publishing','posted'))"
        );
        break;
      case 'used':
        conditions.push(
          "(m.usage_count > 0 OR EXISTS (SELECT 1 FROM scheduled_posts sp WHERE sp.media_id = m.id AND sp.status = 'posted'))"
        );
        break;
      case 'scheduled':
        conditions.push(
          "EXISTS (SELECT 1 FROM scheduled_posts sp WHERE sp.media_id = m.id AND sp.status IN ('scheduled','publishing'))"
        );
        break;
      case 'failed':
        conditions.push(
          "EXISTS (SELECT 1 FROM scheduled_posts sp WHERE sp.media_id = m.id AND sp.status = 'failed')"
        );
        break;
      case 'favorites':
        conditions.push('m.is_favorite = 1');
        break;
      case 'recent':
        conditions.push("m.created_at >= datetime('now', '-7 days')");
        break;
    }

    let orderBy = 'm.created_at DESC';
    if (opts.sort === 'name_asc') orderBy = 'm.name ASC';
    else if (opts.sort === 'most_published' || opts.filter === 'most_published')
      orderBy = 'm.usage_count DESC, m.created_at DESC';
    else if (opts.sort === 'least_published' || opts.filter === 'least_published')
      orderBy = 'm.usage_count ASC, m.created_at ASC';
    else if (opts.sort === 'size_desc') orderBy = 'COALESCE(m.file_size, 0) DESC';

    const whereSql = conditions.join(' AND ');
    const countRow = this.db
      .prepare(`SELECT COUNT(*) as n FROM media_assets m WHERE ${whereSql}`)
      .get(filterParams) as { n: number };

    const rows = this.db
      .prepare(
        `SELECT m.*,
          f.name as folder_name,
          p.name as product_name,
          (SELECT COUNT(*) FROM scheduled_posts sp WHERE sp.media_id = m.id AND sp.status = 'posted') as published_count,
          (SELECT COUNT(*) FROM scheduled_posts sp WHERE sp.media_id = m.id AND sp.status IN ('scheduled','publishing')) as scheduled_count,
          (SELECT MAX(sp.posted_at) FROM scheduled_posts sp WHERE sp.media_id = m.id AND sp.status = 'posted') as last_published_at,
          (SELECT MIN(sp.scheduled_at_utc) FROM scheduled_posts sp WHERE sp.media_id = m.id AND sp.status = 'scheduled') as next_scheduled_at
         FROM media_assets m
         LEFT JOIN media_folders f ON f.id = m.folder_id
         LEFT JOIN products p ON p.id = m.product_id
         WHERE ${whereSql}
         ORDER BY ${orderBy}
         LIMIT @limit OFFSET @offset`
      )
      .all(params) as Array<Record<string, unknown>>;

    return {
      items: rows.map((r) => ({
        ...r,
        isFavorite: Boolean(r.is_favorite),
        tags: safeJsonParse(r.tags_json as string, []),
      })),
      total: countRow.n,
      page,
      pageSize,
    };
  }

  updateAsset(
    accountId: number,
    assetId: string,
    patch: {
      name?: string;
      folderId?: string | null;
      productId?: number | null;
      isFavorite?: boolean;
      tags?: string[];
      notes?: string;
    }
  ): Record<string, unknown> | null {
    const existing = this.db
      .prepare('SELECT * FROM media_assets WHERE id = ? AND account_id = ?')
      .get(assetId, accountId) as MediaAssetRow | undefined;
    if (!existing) return null;

    this.db
      .prepare(
        `UPDATE media_assets SET
          name = COALESCE(?, name),
          folder_id = ?,
          product_id = ?,
          is_favorite = COALESCE(?, is_favorite),
          tags_json = COALESCE(?, tags_json),
          notes = COALESCE(?, notes),
          updated_at = datetime('now')
         WHERE id = ? AND account_id = ?`
      )
      .run(
        patch.name ?? null,
        patch.folderId !== undefined ? patch.folderId : existing.folder_id,
        patch.productId !== undefined ? patch.productId : existing.product_id,
        patch.isFavorite !== undefined ? (patch.isFavorite ? 1 : 0) : null,
        patch.tags !== undefined ? JSON.stringify(patch.tags) : null,
        patch.notes !== undefined ? patch.notes : null,
        assetId,
        accountId
      );

    return this.db
      .prepare('SELECT * FROM media_assets WHERE id = ?')
      .get(assetId) as Record<string, unknown>;
  }

  bulkMove(accountId: number, assetIds: string[], folderId: string | null): number {
    if (!assetIds.length) return 0;
    const tx = this.db.transaction(() => {
      let moved = 0;
      const stmt = this.db.prepare(
        "UPDATE media_assets SET folder_id = ?, updated_at = datetime('now') WHERE id = ? AND account_id = ?"
      );
      for (const id of assetIds) {
        moved += stmt.run(folderId, id, accountId).changes;
      }
      return moved;
    });
    return tx();
  }

  /**
   * Checks whether an asset is referenced by any active scheduled or publishing post.
   * Refuses Cloudinary deletion when active schedule references exist unless forced.
   */
  async deleteAssets(
    accountId: number,
    assetIds: string[],
    opts: { deleteFromCloudinary?: boolean; force?: boolean } = {}
  ): Promise<{
    deleted: string[];
    blocked: Array<{ id: string; name: string; activeScheduledCount: number }>;
  }> {
    const deleted: string[] = [];
    const blocked: Array<{ id: string; name: string; activeScheduledCount: number }> = [];
    const cld = getCloudinaryClient();

    for (const id of assetIds) {
      const asset = this.db
        .prepare('SELECT * FROM media_assets WHERE id = ? AND account_id = ?')
        .get(id, accountId) as MediaAssetRow | undefined;
      if (!asset) continue;

      const activeRefs = this.db
        .prepare(
          `SELECT COUNT(*) as n FROM scheduled_posts
           WHERE (media_id = ? OR cloudinary_url = ?)
             AND account_id = ?
             AND status IN ('scheduled','publishing')`
        )
        .get(id, asset.cloudinary_url, accountId) as { n: number };

      if (activeRefs.n > 0 && !opts.force) {
        blocked.push({
          id,
          name: asset.name,
          activeScheduledCount: activeRefs.n,
        });
        continue;
      }

      if (opts.deleteFromCloudinary && asset.cloudinary_public_id) {
        try {
          await cld.deleteAsset(asset.cloudinary_public_id);
        } catch {
          // Best-effort remote delete
        }
      }

      this.db
        .prepare('DELETE FROM media_assets WHERE id = ? AND account_id = ?')
        .run(id, accountId);
      deleted.push(id);
    }

    return { deleted, blocked };
  }
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
