// server/index.js — PostQueue v2 main server
// All queue/log/folder/stats routes are now profile-scoped via X-Profile-ID.
// item.profile_id is always the authority for POST NOW and background posting.

'use strict';

const express   = require('express');
const cors      = require('cors');
const rateLimit = require('express-rate-limit');
const path      = require('path');
const fs        = require('fs');

const db         = require('./db');
const logger     = require('./logger');
const {
  ensureDefaultAdmin, loginHandler, changePasswordHandler,
  requireAuth, requireProfile,
}                = require('./auth');
const { startScheduler, getProfileCreds, getLastHeartbeat } = require('./scheduler');
const { resumePublishing, validateToken, debugToken }       = require('./instagram');
const { upload, configureCloudinary, uploadVideoToCloudinary, uploadUnsigned } = require('./cloudinary');
const { sendTokenExpiryWarning } = require('./notifications');

// ── Bootstrap ─────────────────────────────────────────────────────────────────

logger.setDB(db);
ensureDefaultAdmin();

const app = express();
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, '../public')));

// ── Rate limiting ─────────────────────────────────────────────────────────────

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 20,
  message: { ok: false, error: 'Too many login attempts — try again in 15 minutes' },
});
const apiLimiter = rateLimit({
  windowMs: 60 * 1000, max: 300,
  message: { ok: false, error: 'Too many requests' },
});
app.use('/api/', apiLimiter);

// ── Input validation ──────────────────────────────────────────────────────────

function validateQueueItem(item) {
  const e = [];
  if (!item.id || typeof item.id !== 'string' || item.id.length > 64)   e.push('Invalid id');
  if (!item.name || typeof item.name !== 'string' || item.name.length > 255) e.push('Invalid name');
  if (item.caption  && item.caption.length  > 2200) e.push('Caption exceeds 2200 characters');
  if (item.hashtags && item.hashtags.length > 2200) e.push('Hashtags exceed 2200 characters');
  if (item.date && !/^\d{4}-\d{2}-\d{2}$/.test(item.date))    e.push('Invalid date (YYYY-MM-DD)');
  if (item.time && !/^\d{2}:\d{2}$/.test(item.time))          e.push('Invalid time (HH:MM)');
  if (item.type && !['reel','feed'].includes(item.type))       e.push('Type must be reel or feed');
  const valid = ['uploading','pending','scheduled','publishing','posted','failed'];
  if (item.status && !valid.includes(item.status))             e.push('Invalid status');
  return e;
}

function assertFolderBelongsToProfile(folderId, profileId) {
  const folder = db.folders.getById(folderId);
  if (!folder) { const e = new Error('Folder not found'); e.status = 404; throw e; }
  if (folder.profile_id !== profileId) { const e = new Error('Forbidden'); e.status = 403; throw e; }
  return folder;
}

function normaliseRow(row) {
  if (!row) return null;
  return {
    id:             row.id,
    name:           row.name,
    size:           row.size,
    cloudinaryUrl:  row.cloudinary_url,
    caption:        row.caption,
    hashtags:       row.hashtags,
    date:           row.date,
    time:           row.time,
    type:           row.type,
    status:         row.status,
    timezone:       row.timezone,
    retryCount:     row.retry_count,
    retryAfter:     row.retry_after,
    igPostId:       row.ig_post_id,
    igContainerId:  row.ig_container_id,
    error:          row.error,
    postedAt:       row.posted_at,
    scheduledAt:    row.scheduled_at,
    createdAt:      row.created_at,
    updatedAt:      row.updated_at,
    profileId:      row.profile_id,
  };
}

// ── Auth routes (public) ──────────────────────────────────────────────────────

app.post('/api/auth/login', loginLimiter, loginHandler);
app.post('/api/auth/change-password', requireAuth, changePasswordHandler);

// ── Profiles API ──────────────────────────────────────────────────────────────

// List all profiles (safe — token never returned)
app.get('/api/profiles', requireAuth, (req, res) => {
  try {
    const profiles = db.profiles.getAll().map(db.profiles.safe);
    res.json(profiles);
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Get single profile
app.get('/api/profiles/:id', requireAuth, (req, res) => {
  try {
    const p = db.profiles.getById(parseInt(req.params.id));
    if (!p) return res.status(404).json({ ok: false, error: 'Profile not found' });
    res.json(db.profiles.safe(p));
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Create profile
app.post('/api/profiles', requireAuth, (req, res) => {
  const { name, username, instagram_account_id, access_token, token_expires_at } = req.body || {};
  if (!name || !username || !instagram_account_id || !access_token)
    return res.status(400).json({ ok: false, error: 'name, username, instagram_account_id, access_token are required' });
  try {
    const result = db.profiles.create({
      name: name.trim(),
      username: username.trim(),
      instagram_account_id: instagram_account_id.trim(),
      plainToken: access_token,
      token_expires_at: token_expires_at || null,
    });
    const p = db.profiles.getById(result.lastInsertRowid);
    logger.info(`Profile created: @${p.username}`);
    res.json({ ok: true, profile: db.profiles.safe(p) });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Update profile
app.put('/api/profiles/:id', requireAuth, (req, res) => {
  const id = parseInt(req.params.id);
  const { name, username, instagram_account_id, access_token, token_expires_at } = req.body || {};
  if (!name || !username || !instagram_account_id || !access_token)
    return res.status(400).json({ ok: false, error: 'name, username, instagram_account_id, access_token are required' });
  try {
    const existing = db.profiles.getById(id);
    if (!existing) return res.status(404).json({ ok: false, error: 'Profile not found' });
    db.profiles.update(id, {
      name: name.trim(),
      username: username.trim(),
      instagram_account_id: instagram_account_id.trim(),
      plainToken: access_token,
      token_expires_at: token_expires_at || null,
    });
    logger.info(`Profile updated: @${username}`);
    res.json({ ok: true, profile: db.profiles.safe(db.profiles.getById(id)) });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Disable profile (soft delete — preserves all queue history)
app.delete('/api/profiles/:id', requireAuth, (req, res) => {
  const id = parseInt(req.params.id);
  if (id === 1) return res.status(400).json({ ok: false, error: 'Cannot disable the primary profile' });
  try {
    const p = db.profiles.getById(id);
    if (!p) return res.status(404).json({ ok: false, error: 'Profile not found' });
    db.profiles.disable(id);
    logger.info(`Profile disabled: @${p.username}`);
    res.json({ ok: true, message: `Profile @${p.username} disabled` });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Re-enable profile
app.post('/api/profiles/:id/enable', requireAuth, (req, res) => {
  const id = parseInt(req.params.id);
  try {
    const p = db.profiles.getById(id);
    if (!p) return res.status(404).json({ ok: false, error: 'Profile not found' });
    db.profiles.enable(id);
    logger.info(`Profile enabled: @${p.username}`);
    res.json({ ok: true, message: `Profile @${p.username} enabled` });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Test token for a specific profile
// Also fetches real expiry from Meta debug endpoint and updates the DB
app.post('/api/profiles/:id/test-token', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id);
  try {
    const p = db.profiles.getById(id);
    if (!p) return res.status(404).json({ ok: false, error: 'Profile not found' });

    const token = db.profiles.getDecryptedToken(id);
    if (!token) return res.json({ ok: false, error: 'No token configured for this profile' });

    const info = await validateToken(token);
    if (!info.id) return res.json({ ok: false, error: info.error?.message || 'Invalid token' });

    // Attempt to get real expiry via debug_token (requires App ID + Secret env vars)
    let expiresAt = null;
    if (process.env.FB_APP_ID && process.env.FB_APP_SECRET) {
      try {
        const debug = await debugToken(token, process.env.FB_APP_ID, process.env.FB_APP_SECRET);
        if (debug?.data?.expires_at && debug.data.expires_at > 0) {
          expiresAt = new Date(debug.data.expires_at * 1000).toISOString();
          db.profiles.updateExpiry(id, expiresAt);
        }
      } catch (_) { /* expiry fetch is best-effort */ }
    }

    res.json({ ok: true, name: info.name, igId: info.id, expiresAt });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ── Queue API — all profile-scoped ───────────────────────────────────────────

app.get('/api/queue', requireAuth, requireProfile, (req, res) => {
  try {
    res.json(db.getAll(req.profileId).map(normaliseRow));
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.get('/api/queue/stats', requireAuth, requireProfile, (req, res) => {
  try {
    res.json(db.stats(req.profileId));
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post('/api/queue', requireAuth, requireProfile, (req, res) => {
  const item   = req.body;
  const errors = validateQueueItem(item);
  if (errors.length) return res.status(400).json({ ok: false, errors });

  // profile_id is always set from the validated header — client cannot override
  item.profile_id = req.profileId;

  try {
    db.upsert(item);
    logger.info(`Queue item upserted: ${item.name}`, item.id, null, req.profileId);
    res.json({ ok: true, item: normaliseRow(db.getById(item.id)) });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post('/api/queue/bulk', requireAuth, requireProfile, (req, res) => {
  const { items } = req.body;
  if (!Array.isArray(items) || !items.length)
    return res.status(400).json({ ok: false, error: 'items array required' });
  if (items.length > 500)
    return res.status(400).json({ ok: false, error: 'Max 500 items per bulk request' });

  const results = [];
  for (const item of items) {
    const errors = validateQueueItem(item);
    if (errors.length) { results.push({ id: item.id, ok: false, errors }); continue; }
    item.profile_id = req.profileId; // always from validated header
    try {
      db.upsert(item);
      results.push({ id: item.id, ok: true });
    } catch (e) {
      results.push({ id: item.id, ok: false, error: e.message });
    }
  }

  logger.info(`Bulk upsert: ${results.filter(r=>r.ok).length}/${items.length} ok`, null, null, req.profileId);
  res.json({ ok: true, results });
});

app.delete('/api/queue/:id', requireAuth, requireProfile, (req, res) => {
  try {
    const item = db.getById(req.params.id);
    if (!item) return res.status(404).json({ ok: false, error: 'Not found' });
    if (item.profile_id !== req.profileId)
      return res.status(403).json({ ok: false, error: 'This item does not belong to the active profile' });
    if (item.status === 'publishing')
      return res.status(409).json({ ok: false, error: 'Cannot delete — item is currently publishing' });
    db.delete(req.params.id);
    logger.info(`Queue item deleted: ${req.params.id}`, null, null, req.profileId);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ── Post now — uses item.profile_id, NOT the X-Profile-ID header ─────────────

app.post('/api/post/:id', requireAuth, async (req, res) => {
  const item = db.getById(req.params.id);
  if (!item) return res.status(404).json({ ok: false, error: 'Item not found' });
  if (item.status === 'publishing')
    return res.status(409).json({ ok: false, error: 'Already publishing' });

  // CRITICAL: use the item's stored profile_id — never the browser's active profile
  const profileId = item.profile_id || 1;
  const profile   = db.profiles.getById(profileId);
  const handle    = profile ? `@${profile.username}` : `profile#${profileId}`;

  db.updateStatus(item.id, {
    status: 'publishing', retryCount: 0, retryAfter: null, igContainerId: null, error: null,
  });

  res.json({ ok: true, message: `Post started for ${handle} — check queue for status` });

  const { postToInstagram } = require('./instagram');
  const creds     = getProfileCreds(profileId);
  const freshItem = db.getById(req.params.id);

  postToInstagram(freshItem, creds).catch(e => {
    logger.error(`Manual post error: ${e.message}`, freshItem.id, null, profileId);
    db.updateStatus(freshItem.id, { status: 'failed', error: e.message, retryCount: 1, retryAfter: null });
  });
});

// ── Video upload (server-side → Cloudinary) ───────────────────────────────────

app.post('/api/upload', requireAuth, upload.single('video'), async (req, res) => {
  if (!req.file) return res.status(400).json({ ok: false, error: 'No video file provided' });

  // Cloudinary is global — no profile needed here
  const creds = { cloudApiKey: process.env.CLOUDINARY_API_KEY, cloudApiSecret: process.env.CLOUDINARY_API_SECRET };
  logger.info(`Cloudinary upload starting: ${req.file.originalname}`);

  try {
    const hasApiCreds = process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET;
    let result;
    if (hasApiCreds) {
      configureCloudinary(creds);
      result = await uploadVideoToCloudinary(req.file.path, req.file.originalname);
    } else {
      const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
      const preset    = process.env.CLOUDINARY_UPLOAD_PRESET;
      if (!cloudName || !preset) {
        try { fs.unlinkSync(req.file.path); } catch (_) {}
        return res.status(400).json({ ok: false, error: 'Cloudinary not configured' });
      }
      result = await uploadUnsigned(req.file.path, cloudName, preset);
    }
    logger.info(`Cloudinary upload complete: ${result.secure_url}`);
    res.json({ ok: true, url: result.secure_url, publicId: result.public_id });
  } catch (e) {
    logger.error(`Cloudinary upload failed: ${e.message}`);
    try { fs.unlinkSync(req.file.path); } catch (_) {}
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── Folder upload (profile-scoped) ────────────────────────────────────────────

app.post('/api/folders/:folderId/upload', requireAuth, requireProfile, upload.single('video'), async (req, res) => {
  if (!req.file) return res.status(400).json({ ok: false, error: 'No file' });

  try {
    assertFolderBelongsToProfile(req.params.folderId, req.profileId);
  } catch (e) {
    try { fs.unlinkSync(req.file.path); } catch (_) {}
    return res.status(e.status || 500).json({ ok: false, error: e.message });
  }

  try {
    const hasApiCreds = process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET;
    let result;
    if (hasApiCreds) {
      configureCloudinary({});
      result = await uploadVideoToCloudinary(req.file.path, req.file.originalname);
    } else {
      result = await uploadUnsigned(req.file.path,
        process.env.CLOUDINARY_CLOUD_NAME, process.env.CLOUDINARY_UPLOAD_PRESET);
    }
    const vid = {
      id:            Math.random().toString(36).slice(2) + Date.now().toString(36),
      folderId:      req.params.folderId,
      name:          req.file.originalname,
      cloudinaryUrl: result.secure_url,
      size:          req.file.size,
    };
    db.folders.upsertVideo(vid);
    logger.info(`Folder video uploaded: ${vid.name}`, null, null, req.profileId);
    res.json({ ok: true, video: vid });
  } catch (e) {
    try { fs.unlinkSync(req.file.path); } catch (_) {}
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── Folders API — all profile-scoped ─────────────────────────────────────────

app.get('/api/folders', requireAuth, requireProfile, (req, res) => {
  try {
    const folders = db.folders.getAll(req.profileId);
    res.json(folders.map(f => ({ ...f, videoCount: db.folders.countVideos(f.id) })));
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post('/api/folders', requireAuth, requireProfile, (req, res) => {
  const { id, name, color } = req.body;
  if (!name || name.length > 80)
    return res.status(400).json({ ok: false, error: 'Name required (max 80 chars)' });
  const fid = id || (Math.random().toString(36).slice(2) + Date.now().toString(36));
  try {
    db.folders.upsert(fid, name.trim(), color, req.profileId);
    logger.info(`Folder upserted: ${name}`, null, null, req.profileId);
    res.json({ ok: true, id: fid });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.delete('/api/folders/:id', requireAuth, requireProfile, (req, res) => {
  try {
    assertFolderBelongsToProfile(req.params.id, req.profileId);
    db.folders.delete(req.params.id);
    res.json({ ok: true });
  } catch (e) { res.status(e.status || 500).json({ ok: false, error: e.message }); }
});

app.get('/api/folders/:id/videos', requireAuth, requireProfile, (req, res) => {
  try {
    assertFolderBelongsToProfile(req.params.id, req.profileId);
    res.json(db.folders.getVideos(req.params.id));
  } catch (e) { res.status(e.status || 500).json({ ok: false, error: e.message }); }
});

app.delete('/api/folders/videos/:id', requireAuth, requireProfile, (req, res) => {
  try {
    // Authorization chain: video → folder → profile
    // A valid authenticated user must not be able to delete another profile's video.
    const video = db.folders.getVideoById(req.params.id);
    if (!video) return res.status(404).json({ ok: false, error: 'Video not found' });

    // Verify the folder containing this video belongs to the active profile
    try {
      assertFolderBelongsToProfile(video.folder_id, req.profileId);
    } catch (e) {
      return res.status(e.status || 403).json({ ok: false, error: e.message });
    }

    db.folders.deleteVideo(req.params.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ── Logs API — profile-scoped ─────────────────────────────────────────────────

app.get('/api/logs', requireAuth, requireProfile, (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit) || 200, 1000);
    res.json(db.getLogs(req.profileId, limit));
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ── Smart Schedule — profile-scoped ──────────────────────────────────────────

app.post('/api/smart-schedule', requireAuth, requireProfile, (req, res) => {
  const { days, blocks, startDate, captions } = req.body;

  if (!days || days < 1 || days > 365)
    return res.status(400).json({ ok: false, error: 'days must be 1–365' });
  if (!Array.isArray(blocks) || !blocks.length)
    return res.status(400).json({ ok: false, error: 'blocks required' });
  if (!startDate || !/^\d{4}-\d{2}-\d{2}$/.test(startDate))
    return res.status(400).json({ ok: false, error: 'startDate required (YYYY-MM-DD)' });

  const captionList = captions
    ? captions.split(/\n---\n|\n\n+|^\d+\.\s*/m).map(s => s.trim()).filter(Boolean)
    : [];
  let captionIndex = 0;
  const nextCaption = () => captionList.length ? captionList[captionIndex++ % captionList.length] : '';

  // Save caption pool for this profile (restores across sessions)
  if (captions) db.setSetting(`caption_pool_${req.profileId}`, captions);

  const created = [];
  const errors  = [];

  for (let day = 0; day < days; day++) {
    const date = offsetDate(startDate, day);

    for (const block of blocks) {
      const { startTime, intervalMins, sources } = block;
      if (!startTime || !Array.isArray(sources)) continue;

      let pool = [];
      for (const src of sources) {
        try {
          assertFolderBelongsToProfile(src.folderId, req.profileId);
        } catch (_) {
          errors.push(`Folder ${src.folderId} not accessible to this profile`);
          continue;
        }
        const vids = db.folders.getVideos(src.folderId);
        if (!vids.length) { errors.push(`Folder ${src.folderId} is empty`); continue; }
        pool = pool.concat(shuffle([...vids]).slice(0, Math.min(src.count, vids.length)));
      }

      pool = shuffle(pool);
      const [h, m] = startTime.split(':').map(Number);
      pool.forEach((vid, i) => {
        const total = h * 60 + m + i * (intervalMins || 2);
        const time  = `${String(Math.floor(total / 60) % 24).padStart(2,'0')}:${String(total % 60).padStart(2,'0')}`;
        const item  = {
          id:            Math.random().toString(36).slice(2) + Date.now().toString(36) + i,
          name:          vid.name,
          size:          vid.size,
          cloudinaryUrl: vid.cloudinary_url || vid.cloudinaryUrl,
          caption:       nextCaption(),
          hashtags:      '',
          date,
          time,
          type:          'reel',
          status:        'scheduled',
          profile_id:    req.profileId, // always set from validated profile header
        };
        try { db.upsert(item); created.push(item.id); }
        catch (e) { errors.push(`Failed to create item: ${e.message}`); }
      });
    }
  }

  logger.info(`Smart schedule: ${created.length} posts over ${days} days`, null, null, req.profileId);
  res.json({ ok: true, created: created.length, errors });
});

// ── Caption pool (per-profile) ────────────────────────────────────────────────

app.get('/api/caption-pool', requireAuth, requireProfile, (req, res) => {
  const pool = db.getSetting(`caption_pool_${req.profileId}`) || '';
  res.json({ pool });
});

app.post('/api/caption-pool', requireAuth, requireProfile, (req, res) => {
  const { pool } = req.body;
  db.setSetting(`caption_pool_${req.profileId}`, pool || '');
  res.json({ ok: true });
});

// ── Legacy creds API — kept for backward compat, proxies to Profile 1 ─────────

app.get('/api/creds', requireAuth, (req, res) => {
  try {
    const p = db.profiles.getById(1);
    const usingEnvVars = !!(process.env.IG_TOKEN && process.env.IG_ACCOUNT_ID);
    res.json({
      usingEnvVars,
      accountId:   p ? p.instagram_account_id : '',
      username:    p ? p.username : '',
      token:       p ? '••••••••…' : '',
    });
  } catch (e) { res.json({ usingEnvVars: false }); }
});

// ── Legacy token test — Profile 1 only ───────────────────────────────────────

app.get('/api/test-token', requireAuth, async (req, res) => {
  try {
    const token = db.profiles.getDecryptedToken(1);
    if (!token) return res.json({ ok: false, error: 'No token for Profile 1' });
    const d = await validateToken(token);
    if (d.id) res.json({ ok: true, name: d.name, id: d.id });
    else res.json({ ok: false, error: d.error?.message || 'Invalid token' });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

// ── Health ─────────────────────────────────────────────────────────────────────

app.get('/api/health', (req, res) => {
  const heartbeat = getLastHeartbeat();
  const stale     = Date.now() - heartbeat > 60_000;
  res.json({
    ok: true,
    status:         stale ? 'degraded' : 'healthy',
    lastHeartbeat:  new Date(heartbeat).toISOString(),
    schedulerStale: stale,
    uptime:         Math.floor(process.uptime()),
    version:        '2.0.0',
  });
});

app.get('/healthz', (req, res) => res.send('ok'));

// ── Token expiry check — run every 12 hours ───────────────────────────────────

async function checkTokenExpiry() {
  const profiles = db.profiles.getActive();
  for (const p of profiles) {
    if (!p.token_expires_at) continue;
    const daysLeft = Math.floor(
      (new Date(p.token_expires_at) - Date.now()) / (1000 * 60 * 60 * 24)
    );
    if (daysLeft <= 7) {
      logger.warn(`Token expiry: @${p.username} expires in ${daysLeft} days`);
      await sendTokenExpiryWarning(p.name, `@${p.username}`, daysLeft);
    }
  }
}

setInterval(checkTokenExpiry, 12 * 60 * 60 * 1000);

// ── Utilities ─────────────────────────────────────────────────────────────────

function offsetDate(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ── Startup ───────────────────────────────────────────────────────────────────

async function startup() {
  logger.info('PostQueue v2 starting…');

  // Run migration (verified backup → schema changes → data association)
  // Hard aborts if backup fails — no data is touched
  await db.runProfileMigration();

  // Resume any items stuck in 'publishing' from a previous crash
  // Uses item.profile_id internally — never global creds
  await resumePublishing();

  startScheduler();

  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    logger.info(`Server listening on port ${PORT}`);
    logger.info(`DB: ${process.env.DATA_DIR || 'data/'}/postqueue.db`);
    const profileCount = db.profiles.getActive().length;
    logger.info(`Profiles loaded: ${profileCount}`);
  });

  // Initial token expiry check
  checkTokenExpiry().catch(() => {});
}

startup().catch(e => {
  console.error('Fatal startup error:', e);
  process.exit(1);
});
