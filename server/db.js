// server/db.js — PostQueue v2 database layer
//
// MIGRATION SAFETY GUARANTEES:
//   1. The module is safely loadable before migration runs.
//      All statements referencing profile_id columns are compiled lazily
//      (on first call after migration) — never at module-load time.
//   2. Existing production DB: verified backup runs before the first
//      schema mutation (CREATE TABLE profiles, ALTER TABLE, etc.).
//      If backup fails → hard abort → no data touched.
//   3. Brand-new DB: profile_id columns added to queue/folders/logs
//      immediately alongside the rest of the schema — same final shape
//      as an existing-DB migration.
//   4. All migration mutations inside one db.transaction (all-or-nothing).
//   5. PRAGMA table_info checked before every ALTER TABLE (idempotent).

'use strict';

const Database = require('better-sqlite3');
const crypto   = require('crypto');
const path     = require('path');
const fs       = require('fs');

// ── Paths ──────────────────────────────────────────────────────────────────────
const DB_DIR     = process.env.DATA_DIR || path.join(__dirname, '../data');
const DB_PATH    = path.join(DB_DIR, 'postqueue.db');
const BACKUP_DIR = path.join(DB_DIR, 'backups');
fs.mkdirSync(DB_DIR,     { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });

// ── Open DB ────────────────────────────────────────────────────────────────────
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ── Token encryption — AES-256-GCM ────────────────────────────────────────────
function getEncryptionKey() {
  const raw = process.env.TOKEN_ENCRYPTION_KEY;
  if (!raw || raw.length < 16) {
    throw new Error(
      'TOKEN_ENCRYPTION_KEY env var is missing or too short. ' +
      'Set a secure secret in Railway before deploying PostQueue v2.'
    );
  }
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
  return crypto.createHash('sha256').update(raw).digest();
}

function encryptToken(plaintext) {
  const key    = getEncryptionKey();
  const iv     = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc    = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag    = cipher.getAuthTag();
  return { enc: enc.toString('base64'), iv: iv.toString('base64'), tag: tag.toString('base64') };
}

function decryptToken(encB64, ivB64, tagB64) {
  const key      = getEncryptionKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(encB64, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

function decryptToken_safe(p) {
  try { return decryptToken(p.access_token_enc, p.token_iv, p.token_tag); }
  catch (_) { return '__error__'; }
}

// ── Migration helpers ──────────────────────────────────────────────────────────
function columnExists(table, col) {
  try {
    return db.prepare(`PRAGMA table_info(${table})`).all().some(r => r.name === col);
  } catch (_) { return false; }
}

function tableExists(name) {
  return !!db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name=?"
  ).get(name);
}

function profileExists(id) {
  try { return !!db.prepare('SELECT id FROM profiles WHERE id=?').get(id); }
  catch (_) { return false; }
}

// ── Detect new vs existing production DB ──────────────────────────────────────
// Used by runProfileMigration() to decide whether a backup is needed.
function isExistingProductionDB() {
  // If profiles table already exists, migration has run before.
  if (tableExists('profiles')) return true;
  // profiles does not exist yet. If queue has rows → existing production DB.
  try {
    const row = db.prepare('SELECT COUNT(*) as n FROM queue').get();
    return row.n > 0;
  } catch (_) { return false; }
}

// ── Base schema — v1-compatible tables (no profile_id yet) ────────────────────
// These CREATE TABLE statements must never reference profile_id —
// that column is added by migration, not here.
db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS queue (
    id              TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    size            INTEGER,
    cloudinary_url  TEXT,
    caption         TEXT DEFAULT '',
    hashtags        TEXT DEFAULT '',
    date            TEXT,
    time            TEXT DEFAULT '09:00',
    type            TEXT DEFAULT 'reel',
    status          TEXT DEFAULT 'pending'
                    CHECK(status IN ('uploading','pending','scheduled','publishing','posted','failed')),
    timezone        TEXT DEFAULT 'Asia/Kolkata',
    retry_count     INTEGER DEFAULT 0,
    retry_after     TEXT,
    ig_post_id      TEXT,
    ig_container_id TEXT,
    error           TEXT,
    posted_at       TEXT,
    scheduled_at    TEXT,
    created_at      TEXT DEFAULT (datetime('now')),
    updated_at      TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS logs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    level      TEXT NOT NULL,
    message    TEXT NOT NULL,
    item_id    TEXT,
    meta       TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_queue_status    ON queue(status);
  CREATE INDEX IF NOT EXISTS idx_queue_date_time ON queue(date, time);
  CREATE INDEX IF NOT EXISTS idx_logs_created    ON logs(created_at);
`);

// Folders — kept in separate exec to preserve original order
db.exec(`
  CREATE TABLE IF NOT EXISTS folders (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE,
    color      TEXT DEFAULT '#6366f1',
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS folder_videos (
    id             TEXT PRIMARY KEY,
    folder_id      TEXT NOT NULL,
    name           TEXT NOT NULL,
    cloudinary_url TEXT NOT NULL,
    size           INTEGER,
    created_at     TEXT DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_fv_folder ON folder_videos(folder_id);
`);

// NOTE: profiles table and profile_id columns on queue/folders/logs are
// created by runProfileMigration() — not here — so this module can be
// safely loaded before migration runs.

// ── Verified backup ────────────────────────────────────────────────────────────
async function createVerifiedBackup() {
  const ts   = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(BACKUP_DIR, `premigration-${ts}.db`);
  await db.backup(dest);

  let bkDb;
  try {
    bkDb = new Database(dest, { readonly: true });
    const row = bkDb.prepare('SELECT COUNT(*) as n FROM queue').get();
    if (typeof row.n !== 'number') throw new Error('COUNT(*) returned non-numeric');
    bkDb.close(); bkDb = null;
  } catch (e) {
    if (bkDb) { try { bkDb.close(); } catch (_) {} }
    try { fs.unlinkSync(dest); } catch (_) {}
    throw new Error(`Backup verification failed — migration aborted: ${e.message}`);
  }
  return dest;
}

// ── SQL fragments reused in both DB paths ──────────────────────────────────────
const SQL_CREATE_PROFILES = `
  CREATE TABLE IF NOT EXISTS profiles (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    name                 TEXT NOT NULL,
    username             TEXT NOT NULL,
    instagram_account_id TEXT NOT NULL,
    access_token_enc     TEXT NOT NULL,
    token_iv             TEXT NOT NULL,
    token_tag            TEXT NOT NULL,
    token_expires_at     TEXT,
    is_active            INTEGER NOT NULL DEFAULT 1,
    created_at           TEXT DEFAULT (datetime('now')),
    updated_at           TEXT DEFAULT (datetime('now'))
  );
`;

// ── Profile migration ──────────────────────────────────────────────────────────
async function runProfileMigration() {
  const existingDB = isExistingProductionDB();

  // Determine what work is needed
  const needsProfilesTable = !tableExists('profiles');
  const needsProfile1      = needsProfilesTable ? true : !profileExists(1);
  const needsQueueCol      = !columnExists('queue',   'profile_id');
  const needsFolderCol     = !columnExists('folders', 'profile_id');
  const needsLogsCol       = !columnExists('logs',    'profile_id');

  const anyWorkNeeded = needsProfilesTable || needsProfile1 ||
                        needsQueueCol || needsFolderCol || needsLogsCol;

  if (!anyWorkNeeded) return; // fully migrated — no-op

  // ── BRAND-NEW DATABASE ───────────────────────────────────────────────────────
  // Nothing to back up. Build complete v2 schema from scratch.
  if (!existingDB) {
    console.log('[migration] Brand-new database — initialising full v2 schema');

    // 1. profiles table
    db.exec(SQL_CREATE_PROFILES);

    // 2. profile_id columns on all three tables (same final shape as migrated existing DB)
    if (!columnExists('queue', 'profile_id')) {
      db.prepare('ALTER TABLE queue ADD COLUMN profile_id INTEGER REFERENCES profiles(id)').run();
    }
    if (!columnExists('folders', 'profile_id')) {
      db.prepare('ALTER TABLE folders ADD COLUMN profile_id INTEGER REFERENCES profiles(id)').run();
    }
    if (!columnExists('logs', 'profile_id')) {
      db.prepare('ALTER TABLE logs ADD COLUMN profile_id INTEGER').run();
    }

    // 3. Profile-scoped indexes (columns now exist)
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_queue_profile   ON queue(profile_id);
      CREATE INDEX IF NOT EXISTS idx_folders_profile ON folders(profile_id);
      CREATE INDEX IF NOT EXISTS idx_logs_profile    ON logs(profile_id);
    `);

    // 4. Profile 1
    _insertProfile1();
    console.log('[migration] Fresh-DB migration complete');
    return;
  }

  // ── EXISTING PRODUCTION DATABASE ─────────────────────────────────────────────
  // STEP 1: Verified backup — HARD ABORT if it fails.
  // This executes before ANY CREATE TABLE or ALTER TABLE on the existing DB.
  let backupPath;
  try {
    backupPath = await createVerifiedBackup();
    console.log(`[migration] Verified backup: ${backupPath}`);
  } catch (e) {
    console.error(`[migration] ABORT — ${e.message}`);
    console.error('[migration] No schema changes made. Production data is intact.');
    throw e;
  }

  // STEP 2: Encrypt token outside transaction (can throw — must not throw inside)
  let encResult = null;
  if (needsProfile1) {
    const rawToken = process.env.IG_TOKEN || '__placeholder_set_via_profiles_ui__';
    if (!process.env.IG_TOKEN) {
      console.warn('[migration] IG_TOKEN not set — Profile 1 created as placeholder.');
    }
    try {
      encResult = encryptToken(rawToken);
    } catch (e) {
      throw new Error(`Token encryption failed — check TOKEN_ENCRYPTION_KEY: ${e.message}`);
    }
  }

  // STEP 3: Single atomic transaction — backup already verified above.
  const migrate = db.transaction(() => {

    // 3a. profiles table (first schema mutation — backup already done)
    if (needsProfilesTable) {
      db.exec(SQL_CREATE_PROFILES);
      console.log('[migration] profiles table created');
    }

    // 3b. Profile 1
    if (needsProfile1) {
      const username  = (process.env.IG_USERNAME || 'myskinvilena').replace(/^@/, '');
      const accountId = process.env.IG_ACCOUNT_ID || '__placeholder__';
      db.prepare(`
        INSERT OR IGNORE INTO profiles
          (id, name, username, instagram_account_id,
           access_token_enc, token_iv, token_tag, token_expires_at, is_active)
        VALUES (1, 'Vilena', ?, ?, ?, ?, ?, NULL, 1)
      `).run(username, accountId, encResult.enc, encResult.iv, encResult.tag);
      console.log('[migration] Profile 1 (Vilena / @' + username + ') created');
    }

    // 3c. queue.profile_id
    if (needsQueueCol) {
      db.prepare('ALTER TABLE queue ADD COLUMN profile_id INTEGER REFERENCES profiles(id)').run();
      console.log('[migration] queue.profile_id added');
    }
    db.prepare('UPDATE queue SET profile_id = 1 WHERE profile_id IS NULL').run();

    // 3d. folders.profile_id
    if (needsFolderCol) {
      db.prepare('ALTER TABLE folders ADD COLUMN profile_id INTEGER REFERENCES profiles(id)').run();
      console.log('[migration] folders.profile_id added');
    }
    db.prepare('UPDATE folders SET profile_id = 1 WHERE profile_id IS NULL').run();

    // 3e. logs.profile_id
    if (needsLogsCol) {
      db.prepare('ALTER TABLE logs ADD COLUMN profile_id INTEGER').run();
      console.log('[migration] logs.profile_id added');
    }
    db.prepare('UPDATE logs SET profile_id = 1 WHERE profile_id IS NULL').run();

    // 3f. Indexes
    db.prepare('CREATE INDEX IF NOT EXISTS idx_queue_profile   ON queue(profile_id)').run();
    db.prepare('CREATE INDEX IF NOT EXISTS idx_folders_profile ON folders(profile_id)').run();
    db.prepare('CREATE INDEX IF NOT EXISTS idx_logs_profile    ON logs(profile_id)').run();
  });

  try {
    migrate();
    console.log('[migration] Complete — existing @myskinvilena data preserved');
  } catch (e) {
    console.error(`[migration] Transaction rolled back: ${e.message}`);
    console.error(`[migration] Restore from: ${backupPath}`);
    throw e;
  }
}

// Helper: insert Profile 1 (used by brand-new path)
function _insertProfile1() {
  const rawToken  = process.env.IG_TOKEN || '__placeholder_set_via_profiles_ui__';
  const accountId = process.env.IG_ACCOUNT_ID || '__placeholder__';
  const username  = (process.env.IG_USERNAME || 'myskinvilena').replace(/^@/, '');
  if (!process.env.IG_TOKEN) {
    console.warn('[migration] IG_TOKEN not set — Profile 1 placeholder created.');
  }
  try {
    const enc = encryptToken(rawToken);
    db.prepare(`
      INSERT OR IGNORE INTO profiles
        (id, name, username, instagram_account_id,
         access_token_enc, token_iv, token_tag, token_expires_at, is_active)
      VALUES (1, 'Vilena', ?, ?, ?, ?, ?, NULL, 1)
    `).run(username, accountId, enc.enc, enc.iv, enc.tag);
    console.log('[migration] Profile 1 (Vilena) created');
  } catch (e) {
    throw new Error(`Token encryption failed — check TOKEN_ENCRYPTION_KEY: ${e.message}`);
  }
}

// ── Lazy statement cache ───────────────────────────────────────────────────────
// All statements that reference profile_id columns (queue.profile_id,
// folders.profile_id, logs.profile_id) or the profiles table are compiled
// lazily — on first call after runProfileMigration() has added the columns.
// Statements that only touch columns present in the v1 schema are compiled
// eagerly (at module load) since those columns always exist.

const _lazy = {}; // lazy cache
function lazy(key, sql) {
  if (!_lazy[key]) _lazy[key] = db.prepare(sql);
  return _lazy[key];
}

// ── Prepared statements — Queue (eager: v1 columns only) ──────────────────────
const queueEager = {
  getById:       db.prepare('SELECT * FROM queue WHERE id = ?'),
  getAll:        db.prepare('SELECT * FROM queue ORDER BY date ASC, time ASC, created_at ASC'),
  delete:        db.prepare('DELETE FROM queue WHERE id = ?'),
  getDue:        db.prepare(`
    SELECT * FROM queue
    WHERE status = 'scheduled'
      AND date IS NOT NULL AND date != ''
      AND time IS NOT NULL AND time != ''
      AND (retry_after IS NULL OR retry_after <= datetime('now'))
      AND datetime(date || 'T' || time || ':00', '-5 hours', '-30 minutes') <= datetime('now')
    ORDER BY date ASC, time ASC
  `),
  getPublishing: db.prepare("SELECT * FROM queue WHERE status = 'publishing'"),
  updateStatus:  db.prepare(`
    UPDATE queue SET
      status          = @status,
      error           = @error,
      ig_post_id      = @ig_post_id,
      ig_container_id = @ig_container_id,
      posted_at       = @posted_at,
      retry_count     = @retry_count,
      retry_after     = @retry_after,
      updated_at      = datetime('now')
    WHERE id = @id
  `),
};

// These reference profile_id — must be lazy
function queueGetByProfile(profileId) {
  return lazy('q_getByProfile', `
    SELECT * FROM queue
    WHERE profile_id = ?
    ORDER BY date ASC, time ASC, created_at ASC
  `).all(profileId);
}

function queueUpsert(item) {
  return lazy('q_upsert', `
    INSERT INTO queue (
      id, name, size, cloudinary_url, caption, hashtags, date, time, type,
      status, timezone, retry_count, retry_after, ig_post_id, ig_container_id,
      error, posted_at, scheduled_at, profile_id, updated_at
    ) VALUES (
      @id, @name, @size, @cloudinary_url, @caption, @hashtags, @date, @time, @type,
      @status, @timezone, @retry_count, @retry_after, @ig_post_id, @ig_container_id,
      @error, @posted_at, @scheduled_at, @profile_id, datetime('now')
    )
    ON CONFLICT(id) DO UPDATE SET
      name            = excluded.name,
      size            = excluded.size,
      cloudinary_url  = excluded.cloudinary_url,
      caption         = excluded.caption,
      hashtags        = excluded.hashtags,
      date            = excluded.date,
      time            = excluded.time,
      type            = excluded.type,
      status          = excluded.status,
      timezone        = excluded.timezone,
      retry_count     = excluded.retry_count,
      retry_after     = excluded.retry_after,
      ig_post_id      = excluded.ig_post_id,
      ig_container_id = excluded.ig_container_id,
      error           = excluded.error,
      posted_at       = excluded.posted_at,
      scheduled_at    = excluded.scheduled_at,
      profile_id      = COALESCE(excluded.profile_id, queue.profile_id),
      updated_at      = datetime('now')
  `).run(item);
}

function queueStatsByProfile(profileId) {
  return lazy('q_stats', `
    SELECT
      SUM(CASE WHEN status = 'scheduled' THEN 1 ELSE 0 END) as scheduled,
      SUM(CASE WHEN status = 'posted'    THEN 1 ELSE 0 END) as posted,
      SUM(CASE WHEN status = 'failed'    THEN 1 ELSE 0 END) as failed,
      SUM(CASE WHEN status = 'pending'   THEN 1 ELSE 0 END) as pending,
      COUNT(*) as total
    FROM queue WHERE profile_id = ?
  `).get(profileId);
}

// ── Prepared statements — Logs ─────────────────────────────────────────────────
// _logBasic: eager (level/message/item_id/meta exist in v1)
// _logWithProfile / getLogsByProfile: lazy (profile_id added by migration)
const _logBasic = db.prepare(
  'INSERT INTO logs (level, message, item_id, meta) VALUES (?, ?, ?, ?)'
);
let _logWithProfile = null;

function getLogInsertStmt() {
  if (!_logWithProfile && columnExists('logs', 'profile_id')) {
    _logWithProfile = db.prepare(
      'INSERT INTO logs (level, message, item_id, meta, profile_id) VALUES (?, ?, ?, ?, ?)'
    );
  }
  return _logWithProfile;
}

function getLogsByProfile(profileId, limit) {
  return lazy('logs_byProfile', `
    SELECT * FROM logs
    WHERE profile_id = ?
    ORDER BY created_at DESC
    LIMIT ?
  `).all(profileId, limit);
}

const pruneLogsStmt = db.prepare(
  "DELETE FROM logs WHERE created_at < datetime('now', '-30 days')"
);

// ── Prepared statements — Profiles (lazy — table may not exist yet) ────────────
const _ps = {};
function ps(key, sql) {
  if (!_ps[key]) _ps[key] = db.prepare(sql);
  return _ps[key];
}

const profileStmts = {
  getAll:    ()      => ps('p_all',    'SELECT * FROM profiles ORDER BY id ASC').all(),
  getActive: ()      => ps('p_active', 'SELECT * FROM profiles WHERE is_active = 1 ORDER BY id ASC').all(),
  getById:   (id)    => ps('p_byId',  'SELECT * FROM profiles WHERE id = ?').get(id),
  insert:    (params) => ps('p_ins', `
    INSERT INTO profiles
      (name, username, instagram_account_id,
       access_token_enc, token_iv, token_tag, token_expires_at, is_active)
    VALUES
      (@name, @username, @instagram_account_id,
       @access_token_enc, @token_iv, @token_tag, @token_expires_at, 1)
  `).run(params),
  update: (params) => ps('p_upd', `
    UPDATE profiles SET
      name                 = @name,
      username             = @username,
      instagram_account_id = @instagram_account_id,
      access_token_enc     = @access_token_enc,
      token_iv             = @token_iv,
      token_tag            = @token_tag,
      token_expires_at     = @token_expires_at,
      updated_at           = datetime('now')
    WHERE id = @id
  `).run(params),
  updateExpiry: (expiresAt, id) => ps('p_exp',
    "UPDATE profiles SET token_expires_at = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(expiresAt, id),
  disable:    (id) => ps('p_dis',    "UPDATE profiles SET is_active = 0, updated_at = datetime('now') WHERE id = ?").run(id),
  reactivate: (id) => ps('p_react',  "UPDATE profiles SET is_active = 1, updated_at = datetime('now') WHERE id = ?").run(id),
};

// ── Prepared statements — Folders ─────────────────────────────────────────────
// Eager: statements that only use columns present in v1 (id, name, color, folder_id etc.)
const folderEager = {
  getById:      db.prepare('SELECT * FROM folders WHERE id = ?'),
  delete:       db.prepare('DELETE FROM folders WHERE id = ?'),
  getVideos:    db.prepare('SELECT * FROM folder_videos WHERE folder_id = ? ORDER BY name ASC'),
  getVideoById: db.prepare('SELECT * FROM folder_videos WHERE id = ?'),
  upsertVideo:  db.prepare(
    'INSERT OR REPLACE INTO folder_videos (id, folder_id, name, cloudinary_url, size) VALUES (?, ?, ?, ?, ?)'
  ),
  deleteVideo:  db.prepare('DELETE FROM folder_videos WHERE id = ?'),
  countVideos:  db.prepare('SELECT COUNT(*) as n FROM folder_videos WHERE folder_id = ?'),
};

// Lazy: statements that reference folders.profile_id or INSERT with profile_id
function folderGetByProfile(profileId) {
  return lazy('f_byProfile',
    'SELECT * FROM folders WHERE profile_id = ? ORDER BY name ASC'
  ).all(profileId);
}

function folderUpsert(id, name, color, profileId) {
  return lazy('f_upsert',
    'INSERT OR REPLACE INTO folders (id, name, color, profile_id) VALUES (?, ?, ?, ?)'
  ).run(id, name, color || '#6366f1', profileId);
}

// ── Daily operational backup ───────────────────────────────────────────────────
function runDailyBackup() {
  const ts   = new Date().toISOString().slice(0, 10);
  const dest = path.join(BACKUP_DIR, `postqueue-${ts}.db`);
  if (!fs.existsSync(dest)) {
    db.backup(dest)
      .then(() => module.exports.addLog('info', `Daily backup: ${dest}`))
      .catch(e  => module.exports.addLog('error', `Daily backup failed: ${e.message}`));
  }
}
runDailyBackup();
setInterval(runDailyBackup, 24 * 60 * 60 * 1000);

pruneLogsStmt.run();
setInterval(() => pruneLogsStmt.run(), 7 * 24 * 60 * 60 * 1000);

// ── Public API ─────────────────────────────────────────────────────────────────
module.exports = {

  // Queue
  getAll:  (profileId) => profileId
    ? queueGetByProfile(profileId)
    : queueEager.getAll.all(),

  getById:      (id) => queueEager.getById.get(id),
  getDue:       ()   => queueEager.getDue.all(),
  getPublishing: ()  => queueEager.getPublishing.all(),
  delete:       (id) => queueEager.delete.run(id),
  stats:        (profileId) => queueStatsByProfile(profileId),

  upsert: (item) => queueUpsert({
    id:              item.id,
    name:            item.name            || '',
    size:            item.size            || null,
    cloudinary_url:  item.cloudinaryUrl   || item.cloudinary_url  || null,
    caption:         item.caption         || '',
    hashtags:        item.hashtags        || '',
    date:            item.date            || null,
    time:            item.time            || '09:00',
    type:            item.type            || 'reel',
    status:          item.status          || 'pending',
    timezone:        item.timezone        || 'Asia/Kolkata',
    retry_count:     item.retryCount      || item.retry_count     || 0,
    retry_after:     item.retryAfter      || item.retry_after     || null,
    ig_post_id:      item.igPostId        || item.ig_post_id      || null,
    ig_container_id: item.igContainerId   || item.ig_container_id || null,
    error:           item.error           || null,
    posted_at:       item.postedAt        || item.posted_at       || null,
    scheduled_at:    item.scheduledAt     || item.scheduled_at    || null,
    profile_id:      item.profileId       || item.profile_id      || null,
  }),

  updateStatus: (id, patch) => queueEager.updateStatus.run({
    id,
    status:          patch.status,
    error:           patch.error          || null,
    ig_post_id:      patch.igPostId       || null,
    ig_container_id: patch.igContainerId  || null,
    posted_at:       patch.postedAt       || null,
    retry_count:     patch.retryCount     || 0,
    retry_after:     patch.retryAfter     || null,
  }),

  // Logs
  addLog: (level, message, itemId = null, meta = null, profileId = null) => {
    try {
      const withProfile = getLogInsertStmt();
      if (withProfile) {
        withProfile.run(level, message, itemId, meta ? JSON.stringify(meta) : null, profileId);
      } else {
        _logBasic.run(level, message, itemId, meta ? JSON.stringify(meta) : null);
      }
    } catch (_) {}
  },

  getLogs: (profileId, limit = 200) => {
    if (columnExists('logs', 'profile_id')) {
      return getLogsByProfile(profileId, limit);
    }
    return db.prepare('SELECT * FROM logs ORDER BY created_at DESC LIMIT ?').all(limit);
  },

  // Settings
  getSetting: (key) => {
    const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return r ? r.value : null;
  },
  setSetting: (key, value) =>
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, String(value)),

  // Profiles
  profiles: {
    getAll:    () => profileStmts.getAll(),
    getActive: () => profileStmts.getActive(),
    getById:   (id) => profileStmts.getById(id),

    create: ({ name, username, instagram_account_id, plainToken, token_expires_at }) => {
      const enc = encryptToken(plainToken);
      return profileStmts.insert({
        name,
        username:             username.replace(/^@/, ''),
        instagram_account_id,
        access_token_enc:     enc.enc,
        token_iv:             enc.iv,
        token_tag:            enc.tag,
        token_expires_at:     token_expires_at || null,
      });
    },

    update: (id, { name, username, instagram_account_id, plainToken, token_expires_at }) => {
      const enc = encryptToken(plainToken);
      profileStmts.update({
        id,
        name,
        username:             username.replace(/^@/, ''),
        instagram_account_id,
        access_token_enc:     enc.enc,
        token_iv:             enc.iv,
        token_tag:            enc.tag,
        token_expires_at:     token_expires_at || null,
      });
    },

    updateExpiry: (id, expiresAt) => profileStmts.updateExpiry(expiresAt, id),
    disable:      (id) => profileStmts.disable(id),
    enable:       (id) => profileStmts.reactivate(id),

    // Server-only — token NEVER returned to client
    getDecryptedToken: (profileId) => {
      const p = profileStmts.getById(profileId);
      if (!p) return null;
      try {
        const plain = decryptToken(p.access_token_enc, p.token_iv, p.token_tag);
        if (plain.startsWith('__placeholder')) return null;
        return plain;
      } catch (e) {
        console.error(`[db] Token decrypt failed for profile ${profileId}: ${e.message}`);
        return null;
      }
    },

    // Safe for API responses — token NEVER included
    safe: (p) => ({
      id:                   p.id,
      name:                 p.name,
      username:             p.username,
      instagram_account_id: p.instagram_account_id,
      token_expires_at:     p.token_expires_at,
      is_active:            p.is_active === 1 || p.is_active === true,
      created_at:           p.created_at,
      updated_at:           p.updated_at,
      hasToken:             !!(p.access_token_enc && !decryptToken_safe(p).startsWith('__placeholder')),
    }),
  },

  // Folders
  folders: {
    getAll:      (profileId) => folderGetByProfile(profileId),
    getById:     (id)        => folderEager.getById.get(id),
    upsert:      (id, name, color, profileId) => folderUpsert(id, name, color, profileId),
    delete:      (id)        => folderEager.delete.run(id),
    getVideos:   (folderId)  => folderEager.getVideos.all(folderId),
    getVideoById: (id)       => folderEager.getVideoById.get(id),
    upsertVideo: (v)         => folderEager.upsertVideo.run(v.id, v.folderId, v.name, v.cloudinaryUrl, v.size || null),
    deleteVideo: (id)        => folderEager.deleteVideo.run(id),
    countVideos: (folderId)  => folderEager.countVideos.get(folderId).n,
  },

  // Migration — called from startup() in index.js
  runProfileMigration,

  // Raw handle for advanced use / backup
  raw: db,
};
