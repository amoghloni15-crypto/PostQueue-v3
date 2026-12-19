// server/instagram.js — PostQueue v2
// Profile-aware Instagram publishing using Instagram Login.
// Each queue item supplies its own profile credentials.
// No token logging anywhere in this file.

'use strict';

const fetch  = (...a) => import('node-fetch').then(({ default: f }) => f(...a));
const logger = require('./logger');
const db     = require('./db');

// ---------------------------------------------------------------------------
// Instagram API configuration
//
// Instagram Login tokens MUST use graph.instagram.com.
// Token debugging remains on graph.facebook.com because the Meta debugger
// endpoint is still used for application-level token inspection.
// ---------------------------------------------------------------------------

const IG_API    = 'https://graph.instagram.com/v26.0';
const DEBUG_API = 'https://graph.facebook.com/v26.0';

const MAX_RETRIES   = 3;
const RETRY_DELAYS  = [30_000, 120_000, 300_000];

// ~8 minutes total polling time.
// Meta recommends checking container status roughly once per minute,
// but we retain the existing scheduler behavior for PostQueue v2.
const POLL_SCHEDULE = [
  5000,
  10000,
  20000,
  30000,
  40000,
  60000,
  60000,
  60000,
  60000,
  60000,
];

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Helper: parse JSON safely
// ---------------------------------------------------------------------------

async function parseJsonResponse(res) {
  try {
    return await res.json();
  } catch (_) {
    return {};
  }
}

// ---------------------------------------------------------------------------
// Single posting attempt
// ---------------------------------------------------------------------------

async function attemptPost(item, creds) {
  const { token, accountId } = creds;

  if (!token || !accountId) {
    return {
      ok: false,
      error: 'Missing credentials (token or accountId) for this profile',
    };
  }

  const url = item.cloudinary_url || item.cloudinaryUrl;

  if (!url) {
    return {
      ok: false,
      error: 'No public video URL — upload to Cloudinary first',
    };
  }

  const caption = [item.caption, item.hashtags]
    .filter(Boolean)
    .join('\n\n');

  // -------------------------------------------------------------------------
  // Step 1 — Create Instagram media container
  //
  // Instagram Login:
  // POST graph.instagram.com/v26.0/{ig_user_id}/media
  // -------------------------------------------------------------------------

  logger.info('Creating IG media container', item.id);

  let container;

  try {
    const body = new URLSearchParams();

    body.set('media_type', 'REELS');
    body.set('video_url', url);

    if (caption) {
      body.set('caption', caption);
    }

    body.set('access_token', token);

    const res = await fetch(`${IG_API}/${accountId}/media`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });

    container = await parseJsonResponse(res);

    if (!res.ok && !container.error) {
      return {
        ok: false,
        error: `Container creation failed with HTTP ${res.status}`,
      };
    }
  } catch (e) {
    return {
      ok: false,
      error: `Network error creating container: ${e.message}`,
    };
  }

  if (!container.id) {
    return {
      ok: false,
      error:
        container.error?.message ||
        'Container creation failed',
    };
  }

  logger.info(`Container created: ${container.id}`, item.id);

  db.updateStatus(item.id, {
    status:        'publishing',
    igContainerId: container.id,
    retryCount:    item.retry_count || 0,
  });

  // -------------------------------------------------------------------------
  // Step 2 — Poll container processing status
  //
  // GET graph.instagram.com/v26.0/{container_id}
  // -------------------------------------------------------------------------

  let ready = false;

  for (let i = 0; i < POLL_SCHEDULE.length; i++) {
    await sleep(POLL_SCHEDULE[i]);

    try {
      const statusUrl =
        `${IG_API}/${container.id}` +
        `?fields=status_code,status` +
        `&access_token=${encodeURIComponent(token)}`;

      const statusRes = await fetch(statusUrl);
      const s = await parseJsonResponse(statusRes);

      if (!statusRes.ok) {
        logger.warn(
          `Container status request failed (HTTP ${statusRes.status})`,
          item.id
        );
        continue;
      }

      logger.info(
        `Container ${container.id} status: ${s.status_code}`,
        item.id
      );

      if (s.status_code === 'FINISHED') {
        ready = true;
        break;
      }

      if (s.status_code === 'ERROR') {
        return {
          ok: false,
          error:
            `Instagram rejected the video: ${s.status || 'ERROR'}`,
        };
      }

      if (s.status_code === 'EXPIRED') {
        return {
          ok: false,
          error: 'Instagram media container expired before publishing',
        };
      }

      if (s.status_code === 'PUBLISHED') {
        return {
          ok: false,
          error: 'Instagram container was already published',
        };
      }
    } catch (e) {
      logger.warn(
        `Poll error (attempt ${i + 1}): ${e.message}`,
        item.id
      );
    }
  }

  if (!ready) {
    return {
      ok: false,
      error: 'Video processing timed out after ~8 minutes',
    };
  }

  // -------------------------------------------------------------------------
  // Step 3 — Publish the finished container
  //
  // POST graph.instagram.com/v26.0/{ig_user_id}/media_publish
  // -------------------------------------------------------------------------

  logger.info(
    `Publishing container ${container.id}`,
    item.id
  );

  try {
    const body = new URLSearchParams();

    body.set('creation_id', container.id);
    body.set('access_token', token);

    const pubRes = await fetch(
      `${IG_API}/${accountId}/media_publish`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      }
    );

    const pub = await parseJsonResponse(pubRes);

    if (pub.id) {
      return {
        ok: true,
        postId: pub.id,
      };
    }

    return {
      ok: false,
      error:
        pub.error?.message ||
        `Publish call failed with HTTP ${pubRes.status}`,
    };
  } catch (e) {
    return {
      ok: false,
      error: `Network error publishing: ${e.message}`,
    };
  }
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

async function postToInstagram(item, creds) {
  const attempt = item.retry_count || 0;

  logger.info(
    `Post attempt ${attempt + 1}/${MAX_RETRIES}`,
    item.id
  );

  const result = await attemptPost(item, creds);

  if (result.ok) {
    db.updateStatus(item.id, {
      status:     'posted',
      igPostId:   result.postId,
      postedAt:   new Date().toISOString(),
      retryCount: attempt + 1,
      retryAfter: null,
    });

    logger.info(
      `Posted successfully — IG post ID: ${result.postId}`,
      item.id
    );

    return result;
  }

  logger.warn(
    `Attempt ${attempt + 1} failed: ${result.error}`,
    item.id
  );

  // -------------------------------------------------------------------------
  // Permanent failure
  // -------------------------------------------------------------------------

  if (attempt + 1 >= MAX_RETRIES) {
    db.updateStatus(item.id, {
      status:     'failed',
      error:      result.error,
      retryCount: attempt + 1,
      retryAfter: null,
    });

    logger.error(
      `Permanently failed after ${MAX_RETRIES} attempts: ${result.error}`,
      item.id
    );

    return result;
  }

  // -------------------------------------------------------------------------
  // Schedule retry
  // -------------------------------------------------------------------------

  const delay =
    RETRY_DELAYS[attempt] ||
    RETRY_DELAYS[RETRY_DELAYS.length - 1];

  const retryAfter =
    new Date(Date.now() + delay)
      .toISOString()
      .replace('T', ' ')
      .slice(0, 19);

  db.updateStatus(item.id, {
    status:        'scheduled',
    error:
      `Attempt ${attempt + 1} failed — retrying at ${retryAfter}: ${result.error}`,
    retryCount:    attempt + 1,
    igContainerId: null,
    retryAfter,
  });

  logger.info(
    `Retry scheduled at ${retryAfter} ` +
    `(attempt ${attempt + 2}/${MAX_RETRIES})`,
    item.id
  );

  return {
    ok: false,
    error: result.error,
    willRetry: true,
  };
}

// ---------------------------------------------------------------------------
// Resume items stuck in "publishing" after a server restart
//
// Uses item.profile_id — never the global/UI profile.
// ---------------------------------------------------------------------------

async function resumePublishing() {
  const { getProfileCreds } = require('./scheduler');

  const stuckItems = db.getPublishing();

  if (!stuckItems.length) {
    return;
  }

  logger.warn(
    `Found ${stuckItems.length} item(s) stuck in "publishing" — resuming`
  );

  for (const item of stuckItems) {
    const profileId = item.profile_id || 1;
    const creds     = getProfileCreds(profileId);
    const profile   = db.profiles.getById(profileId);

    const handle = profile
      ? `@${profile.username}`
      : `profile#${profileId}`;

    if (item.ig_container_id && creds.token && creds.accountId) {
      logger.info(
        `Checking container ${item.ig_container_id} for ${handle}`,
        item.id
      );

      try {
        // ---------------------------------------------------------------
        // Check existing container
        // ---------------------------------------------------------------

        const statusUrl =
          `${IG_API}/${item.ig_container_id}` +
          `?fields=status_code,status` +
          `&access_token=${encodeURIComponent(creds.token)}`;

        const statusRes = await fetch(statusUrl);
        const s = await parseJsonResponse(statusRes);

        if (statusRes.ok && s.status_code === 'FINISHED') {
          // -------------------------------------------------------------
          // Publish existing container
          // -------------------------------------------------------------

          const body = new URLSearchParams();

          body.set(
            'creation_id',
            item.ig_container_id
          );

          body.set(
            'access_token',
            creds.token
          );

          const pubRes = await fetch(
            `${IG_API}/${creds.accountId}/media_publish`,
            {
              method: 'POST',
              headers: {
                'Content-Type':
                  'application/x-www-form-urlencoded',
              },
              body: body.toString(),
            }
          );

          const pub = await parseJsonResponse(pubRes);

          if (pub.id) {
            db.updateStatus(item.id, {
              status:     'posted',
              igPostId:   pub.id,
              postedAt:   new Date().toISOString(),
              retryCount: item.retry_count,
              retryAfter: null,
            });

            logger.info(
              `Resumed & posted: ${pub.id} | ${handle}`,
              item.id
            );

            continue;
          }

          logger.warn(
            `Resume publish failed for ${item.id}: ` +
            `${pub.error?.message || `HTTP ${pubRes.status}`}`,
            item.id
          );
        } else if (s.status_code === 'ERROR') {
          logger.warn(
            `Existing container was rejected: ${s.status || 'ERROR'}`,
            item.id
          );
        } else if (s.status_code === 'EXPIRED') {
          logger.warn(
            `Existing container expired`,
            item.id
          );
        }
      } catch (e) {
        logger.warn(
          `Resume check failed for ${item.id}: ${e.message}`,
          item.id
        );
      }
    }

    // ---------------------------------------------------------------------
    // If the container cannot be resumed, restore the queue item.
    // ---------------------------------------------------------------------

    const ageHours =
      (Date.now() -
        new Date(item.created_at).getTime()) /
      3_600_000;

    if (ageHours < 24) {
      db.updateStatus(item.id, {
        status:     'scheduled',
        error:      'Resumed after server restart',
        retryCount: item.retry_count,
        retryAfter: null,
      });

      logger.info(
        `Reset stuck item to scheduled: ${item.id}`,
        item.id
      );
    } else {
      db.updateStatus(item.id, {
        status:     'failed',
        error:      'Stuck in publishing >24h — manual review needed',
        retryCount: item.retry_count,
        retryAfter: null,
      });

      logger.error(
        `Marked old stuck item failed: ${item.id}`,
        item.id
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Token validation
//
// Instagram Login token validation uses graph.instagram.com.
// We explicitly request id + username so the profile can verify that
// the token belongs to the expected Instagram account.
// ---------------------------------------------------------------------------

async function validateToken(token) {
  if (!token) {
    return {
      error: {
        message: 'Access token is required',
      },
    };
  }

  try {
    const url =
      `${IG_API}/me` +
      `?fields=id,username,name` +
      `&access_token=${encodeURIComponent(token)}`;

    const res = await fetch(url);
    const data = await parseJsonResponse(res);

    if (!res.ok && !data.error) {
      return {
        error: {
          message:
            `Token validation failed with HTTP ${res.status}`,
        },
      };
    }

    return data;
  } catch (e) {
    return {
      error: {
        message: `Token validation network error: ${e.message}`,
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Token debugging
//
// Keep this on graph.facebook.com because Meta's Access Token Debugger
// uses the Graph API debug_token endpoint.
//
// This function does NOT log or expose the token.
// ---------------------------------------------------------------------------

async function debugToken(token, appId, appSecret) {
  if (!token || !appId || !appSecret) {
    return {
      error: {
        message:
          'Token, appId and appSecret are required for token debugging',
      },
    };
  }

  try {
    const inputToken = encodeURIComponent(token);

    const appAccessToken =
      `${appId}|${appSecret}`;

    const url =
      `${DEBUG_API}/debug_token` +
      `?input_token=${inputToken}` +
      `&access_token=${encodeURIComponent(appAccessToken)}`;

    const res = await fetch(url);
    const data = await parseJsonResponse(res);

    if (!res.ok && !data.error) {
      return {
        error: {
          message:
            `Token debug failed with HTTP ${res.status}`,
        },
      };
    }

    return data;
  } catch (e) {
    return {
      error: {
        message: `Token debug network error: ${e.message}`,
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  postToInstagram,
  resumePublishing,
  validateToken,
  debugToken,
};
