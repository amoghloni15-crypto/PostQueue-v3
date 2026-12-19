import fs from 'fs';
import path from 'path';
import { openSqliteDatabase, SqliteDatabase } from './sqliteCompat';
import bcrypt from 'bcryptjs';
import { V3_SCHEMA_SQL } from './schema';
import { decryptSecret, encryptSecret } from '../utils/crypto';
import { localSlotToUtcIso } from '../utils/timezone';
import { logger } from '../utils/logger';

export interface MigrationReport {
  isUpgradeFromV2: boolean;
  backupPath: string | null;
  preCounts: Record<string, number>;
  postCounts: Record<string, number>;
  tokensVerified: number;
}

function tableExists(db: SqliteDatabase, name: string): boolean {
  return Boolean(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
      .get(name)
  );
}

function countRows(db: SqliteDatabase, table: string): number {
  if (!tableExists(db, table)) return 0;
  const row = db.prepare(`SELECT COUNT(*) as n FROM ${table}`).get() as { n: number };
  return row.n;
}

export async function createVerifiedBackup(
  db: SqliteDatabase,
  backupDir: string,
  prefix = 'premigration-v3'
): Promise<string> {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(backupDir, `${prefix}-${ts}.db`);
  await db.backup(dest);

  let verifyDb: SqliteDatabase | null = null;
  try {
    verifyDb = openSqliteDatabase(dest, { readonly: true });
    const tables = verifyDb
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all() as Array<{ name: string }>;
    if (!tables.length) {
      throw new Error('Backup database has no tables');
    }
    if (tableExists(verifyDb, 'queue')) {
      const q = verifyDb.prepare('SELECT COUNT(*) as n FROM queue').get() as { n: number };
      if (typeof q.n !== 'number') throw new Error('Invalid queue count in backup');
    }
    verifyDb.close();
    verifyDb = null;
    return dest;
  } catch (err) {
    if (verifyDb) {
      try {
        verifyDb.close();
      } catch {
        // ignore
      }
    }
    try {
      fs.unlinkSync(dest);
    } catch {
      // ignore
    }
    throw new Error(`Backup verification failed — migration aborted: ${(err as Error).message}`);
  }
}

export async function runMigrations(
  db: SqliteDatabase,
  backupDir: string,
  opts: {
    encryptionKey: string;
    defaultAdminUsername: string;
    defaultAdminPassword: string;
    defaultTimezone: string;
  }
): Promise<MigrationReport> {
  const hasV3Migration =
    tableExists(db, 'schema_migrations') &&
    Boolean(
      db.prepare("SELECT 1 FROM schema_migrations WHERE version = 'v3.0.0'").get()
    );

  if (hasV3Migration) {
    return {
      isUpgradeFromV2: false,
      backupPath: null,
      preCounts: {},
      postCounts: {
        instagram_accounts: countRows(db, 'instagram_accounts'),
        scheduled_posts: countRows(db, 'scheduled_posts'),
        media_folders: countRows(db, 'media_folders'),
        media_assets: countRows(db, 'media_assets'),
      },
      tokensVerified: 0,
    };
  }

  const isUpgradeFromV2 =
    tableExists(db, 'profiles') ||
    tableExists(db, 'queue') ||
    tableExists(db, 'folders');

  const preCounts: Record<string, number> = {
    profiles: countRows(db, 'profiles'),
    queue: countRows(db, 'queue'),
    folders: countRows(db, 'folders'),
    folder_videos: countRows(db, 'folder_videos'),
    logs: countRows(db, 'logs'),
    settings: countRows(db, 'settings'),
  };

  let backupPath: string | null = null;
  if (isUpgradeFromV2) {
    backupPath = await createVerifiedBackup(db, backupDir, 'premigration-v3');
    logger.info(`[migration] Created verified pre-migration backup at ${backupPath}`);
  }

  // Encrypt fallback password hash outside transaction
  const defaultPasswordHash = bcrypt.hashSync(opts.defaultAdminPassword, 12);

  let tokensVerified = 0;

  const applyTx = db.transaction(() => {
    db.exec(V3_SCHEMA_SQL);

    // 1. Ensure default workspace
    const existingWs = db.prepare('SELECT id FROM workspaces WHERE id = 1').get();
    if (!existingWs) {
      db.prepare(
        `INSERT INTO workspaces (id, name, default_timezone) VALUES (1, 'Vilena Workspace', ?)`
      ).run(opts.defaultTimezone);
    }

    // 2. Migrate v2 settings & admin user
    const settingsMap = new Map<string, string>();
    if (tableExists(db, 'settings')) {
      const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{
        key: string;
        value: string;
      }>;
      for (const r of rows) {
        settingsMap.set(r.key, r.value);
        db.prepare(
          `INSERT OR IGNORE INTO application_settings (key, value) VALUES (?, ?)`
        ).run(r.key, r.value);
      }
    }

    const adminUser =
      settingsMap.get('admin_username') || opts.defaultAdminUsername || 'admin';
    const adminHash =
      settingsMap.get('admin_password_hash') || defaultPasswordHash;

    const existingUser = db
      .prepare('SELECT id FROM users WHERE username = ?')
      .get(adminUser) as { id: number } | undefined;

    let userId: number;
    if (!existingUser) {
      const res = db
        .prepare(
          `INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'owner')`
        )
        .run(adminUser, adminHash);
      userId = Number(res.lastInsertRowid);
    } else {
      userId = existingUser.id;
    }
    db.prepare(
      `INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role) VALUES (1, ?, 'owner')`
    ).run(userId);

    // 3. Migrate v2 profiles -> instagram_accounts + account_credentials
    if (tableExists(db, 'profiles')) {
      const v2Profiles = db.prepare('SELECT * FROM profiles ORDER BY id ASC').all() as Array<{
        id: number;
        name: string;
        username: string;
        instagram_account_id: string;
        access_token_enc: string;
        token_iv: string;
        token_tag: string;
        token_expires_at: string | null;
        is_active: number;
        created_at: string;
        updated_at: string;
      }>;

      for (const p of v2Profiles) {
        let isPlaceholder = false;
        try {
          const plain = decryptSecret(
            p.access_token_enc,
            p.token_iv,
            p.token_tag,
            opts.encryptionKey
          );
          if (plain.startsWith('__placeholder')) isPlaceholder = true;
          else tokensVerified++;
        } catch {
          isPlaceholder = true;
        }

        const connStatus = isPlaceholder ? 'placeholder' : 'connected';
        db.prepare(
          `INSERT OR IGNORE INTO instagram_accounts
            (id, workspace_id, name, username, ig_user_id, timezone, connection_status, is_active, created_at, updated_at)
           VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          p.id,
          p.name,
          p.username.replace(/^@/, ''),
          p.instagram_account_id,
          opts.defaultTimezone,
          connStatus,
          p.is_active ? 1 : 0,
          p.created_at || new Date().toISOString(),
          p.updated_at || new Date().toISOString()
        );

        db.prepare(
          `INSERT OR IGNORE INTO account_credentials
            (account_id, access_token_enc, token_iv, token_tag, auth_method, expires_at)
           VALUES (?, ?, ?, ?, 'instagram_login', ?)`
        ).run(p.id, p.access_token_enc, p.token_iv, p.token_tag, p.token_expires_at || null);
      }
    }

    // 4. Migrate v2 folders -> media_folders
    if (tableExists(db, 'folders')) {
      const v2Folders = db.prepare('SELECT * FROM folders').all() as Array<{
        id: string;
        name: string;
        color: string | null;
        profile_id: number | null;
        created_at: string | null;
      }>;
      for (const f of v2Folders) {
        const accId = f.profile_id || 1;
        const accountExists = db
          .prepare('SELECT id FROM instagram_accounts WHERE id = ?')
          .get(accId);
        if (!accountExists) continue;
        db.prepare(
          `INSERT OR IGNORE INTO media_folders (id, account_id, name, color, created_at)
           VALUES (?, ?, ?, ?, ?)`
        ).run(
          f.id,
          accId,
          f.name,
          f.color || '#174C3C',
          f.created_at || new Date().toISOString()
        );
      }
    }

    // 5. Migrate v2 folder_videos -> media_assets
    if (tableExists(db, 'folder_videos')) {
      const v2Videos = db
        .prepare(
          `SELECT fv.*, f.profile_id
           FROM folder_videos fv
           LEFT JOIN folders f ON f.id = fv.folder_id`
        )
        .all() as Array<{
        id: string;
        folder_id: string;
        name: string;
        cloudinary_url: string;
        size: number | null;
        profile_id: number | null;
        created_at: string | null;
      }>;
      for (const v of v2Videos) {
        const accId = v.profile_id || 1;
        const accountExists = db
          .prepare('SELECT id FROM instagram_accounts WHERE id = ?')
          .get(accId);
        if (!accountExists) continue;
        const folderExists = db
          .prepare('SELECT id FROM media_folders WHERE id = ?')
          .get(v.folder_id);
        db.prepare(
          `INSERT OR IGNORE INTO media_assets
            (id, account_id, folder_id, name, cloudinary_url, file_size, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          v.id,
          accId,
          folderExists ? v.folder_id : null,
          v.name,
          v.cloudinary_url,
          v.size || null,
          v.created_at || new Date().toISOString()
        );
      }
    }

    // 6. Migrate v2 queue -> scheduled_posts
    if (tableExists(db, 'queue')) {
      const v2Queue = db.prepare('SELECT * FROM queue').all() as Array<{
        id: string;
        name: string;
        size: number | null;
        cloudinary_url: string | null;
        caption: string | null;
        hashtags: string | null;
        date: string | null;
        time: string | null;
        type: string | null;
        status: string | null;
        timezone: string | null;
        retry_count: number | null;
        retry_after: string | null;
        ig_post_id: string | null;
        ig_container_id: string | null;
        error: string | null;
        posted_at: string | null;
        scheduled_at: string | null;
        profile_id: number | null;
        created_at: string | null;
        updated_at: string | null;
      }>;

      for (const q of v2Queue) {
        const accId = q.profile_id || 1;
        const accountExists = db
          .prepare('SELECT id FROM instagram_accounts WHERE id = ?')
          .get(accId);
        if (!accountExists) continue;
        const tz = q.timezone || opts.defaultTimezone;
        let scheduledAtUtc = q.scheduled_at || null;
        if (!scheduledAtUtc && q.date && q.time) {
          try {
            scheduledAtUtc = localSlotToUtcIso(q.date, q.time, tz);
          } catch {
            scheduledAtUtc = null;
          }
        }
        const retryAfterUtc = q.retry_after
          ? q.retry_after.includes('T')
            ? q.retry_after
            : `${q.retry_after.replace(' ', 'T')}Z`
          : null;

        db.prepare(
          `INSERT OR IGNORE INTO scheduled_posts
            (id, account_id, name, file_size, cloudinary_url, caption, hashtags,
             scheduled_date, scheduled_time, timezone, scheduled_at_utc, post_type,
             status, retry_count, retry_after_utc, ig_container_id, ig_post_id,
             error, posted_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          q.id,
          accId,
          q.name,
          q.size || null,
          q.cloudinary_url || null,
          q.caption || '',
          q.hashtags || '',
          q.date || null,
          q.time || '09:00',
          tz,
          scheduledAtUtc,
          q.type === 'feed' ? 'feed' : 'reel',
          q.status || 'pending',
          q.retry_count || 0,
          retryAfterUtc,
          q.ig_container_id || null,
          q.ig_post_id || null,
          q.error || null,
          q.posted_at || null,
          q.created_at || new Date().toISOString(),
          q.updated_at || new Date().toISOString()
        );
      }
    }

    // 7. Migrate caption_pool_<profileId> from settings
    for (const [key, value] of settingsMap.entries()) {
      const m = key.match(/^caption_pool_(\d+)$/);
      if (m && value.trim()) {
        const accId = parseInt(m[1], 10);
        const accountExists = db
          .prepare('SELECT id FROM instagram_accounts WHERE id = ?')
          .get(accId);
        if (!accountExists) continue;
        const poolRes = db
          .prepare(
            `INSERT INTO caption_pools (account_id, name, folder_name, rotation_mode)
             VALUES (?, 'Migrated Caption Pool', 'General', 'sequential')`
          )
          .run(accId);
        const poolId = Number(poolRes.lastInsertRowid);
        const parts = value
          .split(/\n---\n|\n\n+/)
          .map((s) => s.trim())
          .filter(Boolean);
        for (const body of parts) {
          db.prepare(
            `INSERT INTO captions (pool_id, account_id, body) VALUES (?, ?, ?)`
          ).run(poolId, accId, body);
        }
      }
    }

    // 8. Migrate v2 logs -> activity_logs
    if (tableExists(db, 'logs')) {
      const v2Logs = db.prepare('SELECT * FROM logs').all() as Array<{
        level: string;
        message: string;
        item_id: string | null;
        meta: string | null;
        profile_id: number | null;
        created_at: string | null;
      }>;
      for (const l of v2Logs) {
        const accId = l.profile_id || null;
        const validAcc =
          accId &&
          db.prepare('SELECT id FROM instagram_accounts WHERE id = ?').get(accId)
            ? accId
            : null;
        db.prepare(
          `INSERT INTO activity_logs (level, message, item_id, meta, account_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).run(
          l.level,
          l.message,
          l.item_id,
          l.meta,
          validAcc,
          l.created_at || new Date().toISOString()
        );
      }
    }

    // 9. Mark V3 migration applied
    db.prepare(
      `INSERT INTO schema_migrations (version, notes) VALUES ('v3.0.0', ?)`
    ).run(
      isUpgradeFromV2
        ? `Migrated from v2 (backup: ${backupPath || 'none'})`
        : 'Fresh V3 initialization'
    );
  });

  applyTx();

  // Ensure default admin credential encryption key test works
  if (!isUpgradeFromV2) {
    // Verify encryption helper sanity without logging any secret
    const probe = encryptSecret('probe', opts.encryptionKey);
    decryptSecret(probe.enc, probe.iv, probe.tag, opts.encryptionKey);
  }

  const postCounts: Record<string, number> = {
    instagram_accounts: countRows(db, 'instagram_accounts'),
    scheduled_posts: countRows(db, 'scheduled_posts'),
    media_folders: countRows(db, 'media_folders'),
    media_assets: countRows(db, 'media_assets'),
    activity_logs: countRows(db, 'activity_logs'),
  };

  if (isUpgradeFromV2) {
    if (postCounts.instagram_accounts < preCounts.profiles) {
      throw new Error('Post-migration check failed: instagram_accounts < preCounts.profiles');
    }
    if (postCounts.scheduled_posts < preCounts.queue) {
      throw new Error('Post-migration check failed: scheduled_posts < preCounts.queue');
    }
  }

  return {
    isUpgradeFromV2,
    backupPath,
    preCounts,
    postCounts,
    tokensVerified,
  };
}
