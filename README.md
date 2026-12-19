# PostQueue v2

Instagram Reel scheduler — production-grade build for Railway deployment.

## What's new in v2

| # | Issue | Solution |
|---|-------|----------|
| 1 | Credentials in db.json | Railway env vars + SQLite settings (never in git) |
| 2 | No authentication | JWT login (username + password) |
| 3 | JSON flat-file database | SQLite via `better-sqlite3` |
| 4 | No concurrent write protection | SQLite WAL mode + transactions |
| 5 | 1-minute cron precision | `setInterval` every 15 seconds |
| 6 | Sequential posting | Concurrency-limited pool (2 parallel uploads) |
| 7 | Short IG processing timeout | Exponential-backoff polling up to ~8 minutes |
| 8 | No automatic retries | 3 attempts with 30s / 2m / 5m gaps |
| 9 | Possible duplicate posting | `publishing` state written before publish call |
| 10 | Manual Cloudinary upload | Server-side upload via `/api/upload` with progress |
| 11 | Console-only logging | Winston → file + SQLite + in-dashboard log view |
| 12 | No notifications | Telegram + Discord webhook support |
| 13 | Hardcoded timezone | Per-item timezone field (defaults IST) |
| 14 | No queue backup | Automatic daily SQLite backup |
| 15 | No request validation | Full input validation on all API routes |
| 16 | No dashboard statistics | Stats cards + next-post countdown |
| 17 | No search/filter | Name/caption search + status filter |
| 18 | No bulk scheduling | Bulk upload + auto-schedule with interval picker |
| 19 | No calendar | 7-day calendar strip with dot indicators |
| 20 | No health monitoring | `/api/health` + dashboard indicator |
| 21 | No graceful restart handling | Resume `publishing` items on startup |
| 22 | No concurrency limit management | `MAX_CONCURRENT = 2` pool with in-flight tracking |

---

## Quick start (local)

```bash
git clone <your-repo>
cd postqueue

# Install deps
npm install

# Set minimum env vars (or use .env file)
export JWT_SECRET="your-random-64-char-secret"
export ADMIN_PASSWORD="your-secure-password"
export IG_TOKEN="EAABsbCS..."
export IG_ACCOUNT_ID="17841400000000000"
export CLOUDINARY_CLOUD_NAME="mycloud"
export CLOUDINARY_API_KEY="123456789"
export CLOUDINARY_API_SECRET="AbCdEfGh..."

npm start
# → http://localhost:3000
```

---

## Railway deployment

### 1. Create Railway project

```bash
railway login
railway init
railway up
```

### 2. Set environment variables (Railway → Variables tab)

**Required:**

| Variable | Description |
|----------|-------------|
| `JWT_SECRET` | Random 64-char string — generate with `openssl rand -hex 32` |
| `ADMIN_PASSWORD` | Your login password (min 8 chars) |
| `IG_TOKEN` | Instagram Graph API access token |
| `IG_ACCOUNT_ID` | Instagram Business Account ID |

**Cloudinary (choose signed OR unsigned):**

Signed (recommended — more reliable, no CORS issues):

| Variable | Description |
|----------|-------------|
| `CLOUDINARY_CLOUD_NAME` | Your cloud name |
| `CLOUDINARY_API_KEY` | API key |
| `CLOUDINARY_API_SECRET` | API secret |

Unsigned fallback (simpler setup):

| Variable | Description |
|----------|-------------|
| `CLOUDINARY_CLOUD_NAME` | Your cloud name |
| `CLOUDINARY_UPLOAD_PRESET` | Unsigned upload preset name |

**Notifications (optional):**

| Variable | Description |
|----------|-------------|
| `TELEGRAM_BOT_TOKEN` | Bot token from @BotFather |
| `TELEGRAM_CHAT_ID` | Your chat ID |
| `DISCORD_WEBHOOK_URL` | Discord channel webhook URL |

**Other (optional):**

| Variable | Description |
|----------|-------------|
| `ADMIN_USERNAME` | Login username (default: `admin`) |
| `DATA_DIR` | Where to store SQLite + logs (default: `./data`) |
| `PORT` | Server port (Railway sets this automatically) |

### 3. Add a persistent volume

In Railway → your service → Volumes:
- Mount path: `/app/data`
- Then set `DATA_DIR=/app/data`

This ensures the database and logs survive deploys.

---

## Default login

```
Username: admin
Password: postqueue2024  (set ADMIN_PASSWORD to change)
```

**Change your password** on first login: Settings → Change password.

---

## API reference

All routes except `/api/auth/login` and `/healthz` require:

```
Authorization: Bearer <jwt>
```

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/auth/login` | Login → JWT |
| POST | `/api/auth/change-password` | Change password |
| GET | `/api/queue` | All queue items |
| POST | `/api/queue` | Upsert item |
| POST | `/api/queue/bulk` | Bulk upsert (max 500) |
| DELETE | `/api/queue/:id` | Delete item |
| GET | `/api/queue/stats` | Stats summary |
| POST | `/api/upload` | Upload video → Cloudinary |
| POST | `/api/post/:id` | Post now |
| GET | `/api/creds` | Get creds (masked) |
| POST | `/api/creds` | Save creds |
| GET | `/api/test-token` | Test IG token |
| GET | `/api/logs` | Activity logs |
| GET | `/api/health` | Health status |
| GET | `/healthz` | Railway healthcheck |

---

## Architecture

```
server/
  index.js        — Express server, all routes
  db.js           — SQLite layer (better-sqlite3)
  instagram.js    — IG API poster with retries + backoff
  scheduler.js    — 15-second cron, concurrency pool
  notifications.js — Telegram + Discord alerts
  cloudinary.js   — Server-side video upload
  auth.js         — JWT + bcrypt auth
  logger.js       — Winston → file + DB
public/
  index.html      — Single-file frontend (no build step)
data/             — Created at runtime (add to .gitignore)
  postqueue.db
  backups/
  logs/
  tmp/
```

---

## Scheduler timing

The scheduler runs every **15 seconds**. A Reel scheduled for `05:30:00` will start posting within 15 seconds of that time.

Instagram video processing is polled with exponential backoff:
`5s → 10s → 20s → 30s → 40s → 60s → 60s → 60s → 60s → 60s`
Total budget: ~8 minutes before timeout.

If posting fails, retries happen at:
- Attempt 2: 30 seconds later
- Attempt 3: 2 minutes later  
- Final failure after 3 total attempts.
