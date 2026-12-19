// server/scheduler.js — PostQueue v2
// Profile-aware scheduler: each queue item posts via its own stored profile_id.
// The browser's active profile NEVER influences background posting.
//
// Unchanged from v1: 15-second tick, MAX_CONCURRENT=2, retry logic, heartbeat.

'use strict';

const db                   = require('./db');
const logger               = require('./logger');
const { postToInstagram }  = require('./instagram');
const { sendNotification } = require('./notifications');

const MAX_CONCURRENT = 2;

let activeJobs = 0;
const activeIds   = new Set();
let lastHeartbeat = Date.now();

function getLastHeartbeat() { return lastHeartbeat; }

// ---------------------------------------------------------------------------
// Credential resolution — profile_id is ALWAYS the authority
// ---------------------------------------------------------------------------

// Primary: load from profiles table (decrypted AES-256-GCM token)
// Fallback: env vars (Profile 1 only, during migration window)
// Final fallback: legacy settings blob (Profile 1 only)
// Cloudinary always comes from env vars (global, not per-profile)

function getProfileCreds(profileId) {
  const cloudinary = {
    cloudName:      process.env.CLOUDINARY_CLOUD_NAME,
    cloudApiKey:    process.env.CLOUDINARY_API_KEY,
    cloudApiSecret: process.env.CLOUDINARY_API_SECRET,
  };

  // Primary: profiles table
  const profile = db.profiles.getById(profileId);
  if (profile && profile.is_active) {
    const token = db.profiles.getDecryptedToken(profileId);
    if (token) {
      return {
        token,
        accountId: profile.instagram_account_id,
        username:  profile.username,
        ...cloudinary,
      };
    }
  }

  // Fallback for Profile 1: environment variables (migration window)
  if (profileId === 1 && process.env.IG_TOKEN && process.env.IG_ACCOUNT_ID) {
    return {
      token:     process.env.IG_TOKEN,
      accountId: process.env.IG_ACCOUNT_ID,
      username:  process.env.IG_USERNAME || '',
      ...cloudinary,
    };
  }

  // Final fallback for Profile 1: legacy settings blob
  if (profileId === 1) {
    try {
      const raw = db.getSetting('creds');
      if (raw) {
        const parsed = JSON.parse(raw);
        return { ...parsed, ...cloudinary };
      }
    } catch (_) {}
  }

  return { ...cloudinary };
}

// Deprecated alias — kept so any residual callers don't break during transition
function getCreds() { return getProfileCreds(1); }

// ---------------------------------------------------------------------------
// Process a single due item
// ---------------------------------------------------------------------------

async function processItem(item) {
  if (activeIds.has(item.id)) return;
  activeIds.add(item.id);
  activeJobs++;

  // item.profile_id is the ONLY authority — never use the browser session
  const profileId = item.profile_id || 1;
  const profile   = db.profiles.getById(profileId);
  const handle    = profile ? `@${profile.username}` : `profile#${profileId}`;

  logger.info(
    `[scheduler] Starting: ${item.name} | Profile: ${handle}`,
    item.id,
    null,
    profileId
  );

  const creds = getProfileCreds(profileId);

  try {
    const result = await postToInstagram(item, creds);

    if (result.ok) {
      logger.info(`[scheduler] Posted: ${item.name} | ${handle}`, item.id, null, profileId);
      await sendNotification('success', item, result, handle);
    } else if (result.willRetry) {
      logger.info(`[scheduler] Retry queued: ${item.name} | ${handle}`, item.id, null, profileId);
    } else {
      logger.error(
        `[scheduler] Permanently failed: ${item.name} | ${handle} — ${result.error}`,
        item.id, null, profileId
      );
      await sendNotification('failure', item, result, handle);
    }
  } catch (e) {
    logger.error(`[scheduler] Unexpected error: ${e.message}`, item.id, null, profileId);
    db.updateStatus(item.id, {
      status:     'failed',
      error:      e.message,
      retryCount: (item.retry_count || 0) + 1,
      retryAfter: null,
    });
    await sendNotification('failure', item, { error: e.message }, handle);
  } finally {
    activeIds.delete(item.id);
    activeJobs--;
  }
}

// ---------------------------------------------------------------------------
// Scheduler tick — every 15 seconds
// ---------------------------------------------------------------------------

async function schedulerTick() {
  lastHeartbeat = Date.now();

  if (activeJobs >= MAX_CONCURRENT) return;

  const due   = db.getDue();
  if (!due.length) return;

  const slots     = MAX_CONCURRENT - activeJobs;
  const toProcess = due.slice(0, slots);

  logger.info(`[scheduler] ${due.length} due, processing ${toProcess.length} (${activeJobs} active)`);

  for (const item of toProcess) {
    processItem(item); // intentionally not awaited — concurrent
  }
}

function startScheduler() {
  setInterval(schedulerTick, 15_000);
  logger.info('[scheduler] Started — 15-second tick, MAX_CONCURRENT=' + MAX_CONCURRENT);
}

module.exports = { startScheduler, getCreds, getProfileCreds, getLastHeartbeat };
