# Existing System Audit — PostQueue v2

**Audited Source:** Extracted `postqueue-main.zip` (Baseline commit `e2af409` on branch `main`)  
**Audit Date:** 2026-12-20  
**Target Upgrade Branch:** `feature/postqueue-v3`

---

## 1. Repository Inventory

| File | Size | Role in PostQueue v2 |
| --- | --- | --- |
| `package.json` | 726 B | Node >=18, Express 4.18, `better-sqlite3` 9.4, `cloudinary` 2.0, `bcryptjs`, `jsonwebtoken`, `multer`, `node-fetch`, `winston`, `cors`, `express-rate-limit` |
| `Procfile` | 26 B | `web: node server/index.js` |
| `railway.toml` | 191 B | Railpack builder, `startCommand = "node server/index.js"`, `healthcheckPath = "/healthz"`, `restartPolicyType = "ON_FAILURE"` |
| `.node-version` | 3 B | `20` |
| `server/index.js` | 27,512 B | Monolithic Express server, all routes, Smart Schedule generator, token expiry timer, startup |
| `server/db.js` | 30,509 B | `better-sqlite3` WAL database, AES-256-GCM token encryption, v1→v2 profile migration, daily backup, all prepared statements |
| `server/auth.js` | 5,160 B | Single-admin bcrypt + JWT (30d), `x-api-key` support, `requireAuth`, `requireProfile` (`X-Profile-ID` header) |
| `server/instagram.js` | 15,835 B | `graph.instagram.com/v26.0` Reels container creation, polling, `media_publish`, `resumePublishing`, `validateToken`, `debugToken` |
| `server/scheduler.js` | 5,136 B | 15-second `setInterval`, global `MAX_CONCURRENT = 2`, credential lookup (`profiles` → env → legacy `settings`) |
| `server/cloudinary.js` | 3,287 B | Multer temp disk upload (`data/tmp`), signed SDK chunked upload + unsigned upload fallback, 4 GB limit |
| `server/logger.js` | 1,841 B | Winston console + rotating file (`data/logs/`) + SQLite `logs` table insert |
| `server/notifications.js` | 3,105 B | Telegram Bot API + Discord Webhook notifications for post success/failure and token expiry |
| `public/index.html` | 84,139 B | Single-file HTML/CSS/vanilla JS SPA (1,528 lines) using Tabler Icons CDN |

---

## 2. Database Schema Audit (`server/db.js`)

Existing SQLite tables in `postqueue.db`:

1. **`settings`**: `(key TEXT PRIMARY KEY, value TEXT NOT NULL)` — stores `admin_username`, `admin_password_hash`, `api_key`, `creds`, `caption_pool_{profileId}`.
2. **`profiles`**: `(id AUTOINCREMENT, name, username, instagram_account_id, access_token_enc, token_iv, token_tag, token_expires_at, is_active, created_at, updated_at)`. Tokens encrypted with AES-256-GCM using `TOKEN_ENCRYPTION_KEY`.
3. **`queue`**: `(id TEXT PK, name, size, cloudinary_url, caption, hashtags, date, time, type, status CHECK('uploading','pending','scheduled','publishing','posted','failed'), timezone, retry_count, retry_after, ig_post_id, ig_container_id, error, posted_at, scheduled_at, created_at, updated_at, profile_id)`.
4. **`folders`**: `(id TEXT PK, name UNIQUE, color, created_at, profile_id)`. **Note:** `name TEXT NOT NULL UNIQUE` is globally unique rather than scoped per profile (`UNIQUE(profile_id, name)`), which prevents two profiles from having a folder with the same name!
5. **`folder_videos`**: `(id TEXT PK, folder_id, name, cloudinary_url, size, created_at)`. No `UNIQUE` or content hash, no usage tracking, no foreign key `ON DELETE CASCADE` on `folder_id`.
6. **`logs`**: `(id AUTOINCREMENT, level, message, item_id, meta, created_at, profile_id)`.

---

## 3. Existing API Endpoints Audit (`server/index.js`)

| Method & Path | Auth / Scope | Purpose |
| --- | --- | --- |
| `POST /api/auth/login` | Public + `loginLimiter` | Single-admin login → 30d JWT |
| `POST /api/auth/change-password` | `requireAuth` | Updates `admin_password_hash` |
| `GET /api/profiles` | `requireAuth` | Lists all profiles (masked, no token) |
| `GET /api/profiles/:id` | `requireAuth` | Single profile (masked) |
| `POST /api/profiles` | `requireAuth` | Manually create profile with pasted token |
| `PUT /api/profiles/:id` | `requireAuth` | Update profile (requires re-entering token) |
| `DELETE /api/profiles/:id` | `requireAuth` | Soft-disable profile (`id !== 1`) |
| `POST /api/profiles/:id/enable` | `requireAuth` | Re-enable profile |
| `POST /api/profiles/:id/test-token` | `requireAuth` | Validate token via `/me` & optional `debug_token` |
| `GET /api/queue` | `requireAuth` + `requireProfile` | List queue items for active profile |
| `GET /api/queue/stats` | `requireAuth` + `requireProfile` | Counts by status for active profile |
| `POST /api/queue` | `requireAuth` + `requireProfile` | Upsert single queue item |
| `POST /api/queue/bulk` | `requireAuth` + `requireProfile` | Bulk upsert (max 500, no transaction) |
| `DELETE /api/queue/:id` | `requireAuth` + `requireProfile` | Delete non-publishing item |
| `POST /api/post/:id` | `requireAuth` | Immediate post using `item.profile_id` |
| `POST /api/upload` | `requireAuth` | Upload single video to Cloudinary |
| `POST /api/folders/:folderId/upload` | `requireAuth` + `requireProfile` | Upload video to Cloudinary & save in folder |
| `GET /api/folders` | `requireAuth` + `requireProfile` | List profile folders with video count |
| `POST /api/folders` | `requireAuth` + `requireProfile` | Create/replace folder |
| `DELETE /api/folders/:id` | `requireAuth` + `requireProfile` | Delete folder (leaves orphan `folder_videos`) |
| `GET /api/folders/:id/videos` | `requireAuth` + `requireProfile` | List videos in folder |
| `DELETE /api/folders/videos/:id` | `requireAuth` + `requireProfile` | Delete video reference from folder |
| `GET /api/logs` | `requireAuth` + `requireProfile` | Recent logs (up to 1000) |
| `POST /api/smart-schedule` | `requireAuth` + `requireProfile` | Generate multi-day block schedule from folders + caption pool |
| `GET/POST /api/caption-pool` | `requireAuth` + `requireProfile` | Load/save raw caption pool string |
| `GET /api/creds` | `requireAuth` | Legacy masked Profile 1 creds |
| `GET /api/test-token` | `requireAuth` | Legacy Profile 1 token test |
| `GET /api/health` / `GET /healthz` | Public | Healthcheck & scheduler heartbeat |

---

## 4. Identified Bugs & Architectural Limitations

All 12 reliability issues from the engineering checklist were verified directly in the v2 source code:

1. **Random video repetition across scheduling blocks (`server/index.js:487`)**: Every block on every day runs `shuffle([...vids]).slice(0, src.count)` independently with no persistent usage tracking or cross-block deduplication.
2. **Local midnight vs UTC ISO date shifting (`server/index.js:595-599`, `public/index.html:1027-1031`)**: `new Date(dateStr + 'T00:00:00').toISOString().slice(0, 10)` shifts dates backward by 1 day on positive UTC offsets such as `Asia/Kolkata` (+05:30).
3. **Midnight rollover bug (`server/index.js:493-494`)**: `Math.floor(total / 60) % 24` wraps time past `23:59` back to `00:xx` on the *same* `date` instead of incrementing `date` by +1 day.
4. **Duplicate publishing on uncertain `media_publish` outcome (`server/instagram.js:239-270, 348`)**: Network timeout or uncertain HTTP response on `media_publish` triggers retry with `igContainerId: null`, creating a brand new container and potentially publishing a duplicate Reel.
5. **Crash recovery age measured from `created_at` (`server/instagram.js:488-493`)**: `resumePublishing()` computes `(Date.now() - new Date(item.created_at).getTime()) / 3_600_000`. A Reel scheduled >24h in advance that crashes mid-publish is marked `failed` instead of being recovered.
6. **Disabled profiles consume retry attempts (`server/db.js:385-393`)**: `getDue()` does not join `profiles` to verify `is_active = 1` and valid token status; scheduler runs `postToInstagram` with missing credentials and burns `retry_count` to permanent failure.
7. **Duplicate schedule generation**: `/api/smart-schedule` has no idempotency key or batch lock, so double-clicking or retrying creates duplicate schedules.
8. **Partial batch schedule creation (`server/index.js:508-509`)**: Items are inserted individually without a SQLite transaction; errors leave partial schedules.
9. **Token expiry causing repeated failures**: No automatic token refresh (`refresh_access_token`) and no auth-failure classification to pause a profile when a token expires or is revoked.
10. **Global concurrency & hardcoded IST offset (`server/scheduler.js:14`, `server/db.js:391`)**: `MAX_CONCURRENT = 2` is global across all profiles, and `getDue()` hardcodes `'-5 hours', '-30 minutes'` instead of computing `scheduled_at` UTC timestamps from each item/account's IANA timezone.
11. **Unreachable retry delay (`server/instagram.js:23-24, 313, 334`)**: `MAX_RETRIES = 3` and `RETRY_DELAYS = [30_000, 120_000, 300_000]`. On attempt 2 (`attempt + 1 >= 3`), it marks permanent failure immediately, so `300_000` (5 min) is never used.
12. **Manual publishing bypasses scheduler (`server/index.js:284-309`)**: `/api/post/:id` invokes `postToInstagram` directly without registering in `activeIds` / `activeJobs`, risking concurrent duplicate execution with the 15s tick.

Additional structural limitations identified:
- **No Instagram OAuth Login**: Profiles require manually copying tokens and account IDs from Meta Developer Dashboard.
- **No Webhooks or Automation Engine**: Zero support for comments, DMs, story replies, Manychat-style flows, CRM contacts, unified inbox, or product/link tracking.
- **Folder table constraint**: `folders.name` has a global `UNIQUE` constraint instead of per-account uniqueness, and `DELETE /api/folders/:id` does not clean up `folder_videos`.
- **Single-file 1,528-line frontend (`public/index.html`)**: No build step, no TypeScript, no modular components, no dark mode, no calendar month/week views, no media search/usage tracking.

---

## 5. Features to Preserve (100% Parity Required)

- Username/password login + password change + API key auth (`x-api-key`)
- Multi-profile isolation (`X-Profile-ID` header + strict `item.profile_id` authority for jobs)
- AES-256-GCM encrypted token storage using `TOKEN_ENCRYPTION_KEY`
- Cloudinary signed and unsigned video uploads up to 4 GB
- Folders + folder video uploads + deletion
- Single video queue, bulk upload & schedule, Smart Schedule with caption pool (`---` / blank-line separator)
- Manual "Post Now", automated retry handling, server-restart recovery
- Telegram & Discord notifications + token expiry alerts
- Activity logs, daily SQLite backups, `/api/health` and `/healthz`
- Seamless migration of existing `postqueue.db` with verified pre-migration backup
