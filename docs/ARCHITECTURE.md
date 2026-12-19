# System Architecture — PostQueue V3

## 1. Architectural Overview

PostQueue V3 is a modular TypeScript full-stack Instagram scheduling and marketing automation platform designed for low-cost single-instance Railway deployment (with persistent `/app/data` storage) and local Windows 11 development (`D:\Projects\PostQueue-V3`).

```
┌────────────────────────────────────────────────────────────────────────────┐
│                              React + Vite UI                               │
│  Linear/Stripe-inspired Design System · Dark/Light · Ctrl+K Command Bar    │
│  Media Library · Smart Schedule · Calendar · Flow Builder · Inbox · CRM    │
└─────────────────────────────────────┬──────────────────────────────────────┘
                                      │ HTTPS / REST + Cookie/JWT + SSE/Poll
┌─────────────────────────────────────▼──────────────────────────────────────┐
│                         Express API Server (TS)                            │
│  Security: Helmet, CORS, Rate Limit, Auth (JWT/HttpOnly Cookie + API Key)  │
│  Webhook Receiver: Raw Body + X-Hub-Signature-256 Verification             │
│  OAuth Callback: Instagram Login (PKCE / Single-use State)                 │
└──────┬───────────────────────────────┬──────────────────────────────┬──────┘
       │                               │                              │
┌──────▼──────────────┐     ┌──────────▼──────────┐        ┌──────────▼──────┐
│  Modular Services   │     │  Background Workers │        │  External APIs  │
│  - Auth & Workspace │     │  - Publish Worker   │        │  - Instagram    │
│  - IG Account/OAuth │     │  - Token Refresher  │        │    Graph API    │
│  - Smart Scheduler  │     │  - Webhook Worker   │        │    (v26.0)      │
│  - Caption Engine   │     │  - Flow Timer/Delay │        │  - Cloudinary   │
│  - Automation Engine│     │  - Insights Sync    │        │  - Shopify      │
│  - Eligibility Gate │     │  - Backup & Cleanup │        │    (Optional)   │
│  - Inbox & CRM      │     └──────────┬──────────┘        │  - Telegram /   │
│  - Product & Links  │                │                   │    Discord      │
└──────┬──────────────┘                │                   └─────────────────┘
       │                               │
┌──────▼───────────────────────────────▼──────────────────────────────────────┐
│                     SQLite (better-sqlite3, WAL Mode)                       │
│  Atomic Job Claiming · Worker Leases · Heartbeats · Transactional Batches   │
│  Encrypted Credentials (AES-256-GCM) · Immutable Published Flow Versions    │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Technology Stack

### Frontend (`client/`)
- **React 18 + TypeScript + Vite**
- **Tailwind CSS** with CSS semantic design tokens (Light `#F7F8F7` / Accent `#174C3C`, Dark `#101412` / Accent `#78C6A1`)
- **UI Primitives:** Radix UI (`@radix-ui/react-dialog`, `dropdown-menu`, `tabs`, `tooltip`, `select`, `switch`, `popover`, `scroll-area`) + custom accessible shadcn-style components
- **Icons:** `lucide-react` (thin, consistent outline icons)
- **Data Fetching:** `@tanstack/react-query`
- **Forms & Validation:** `react-hook-form` + `@hookform/resolvers` + `zod`
- **Visual Flow Builder:** `@xyflow/react` (React Flow v12)
- **Charts:** `recharts`
- **Dates & Timezones:** `luxon` (full IANA timezone support, DST, leap years, midnight rollover)

### Backend (`server/`)
- **Node.js 20+ / TypeScript** (`tsc` build to `dist/server/`, `tsx` for dev/test)
- **Express.js** with strict modular routers & controllers
- **Database:** `better-sqlite3` (WAL mode, `busy_timeout = 5000`, foreign keys ON, transactional migration runner)
- **Validation:** `zod` on all request bodies, queries, and config
- **Security:** `helmet`, `cors`, `cookie-parser`, `express-rate-limit`, `bcryptjs`, `jsonwebtoken`, AES-256-GCM credential encryption, HMAC-SHA256 webhook verification
- **Media:** `cloudinary` + `multer`
- **Logging:** `winston` with automatic secret redaction + SQLite `audit_logs` & `activity_logs`

---

## 3. Backend Module Boundaries (`server/src/`)

| Module | Responsibility |
| --- | --- |
| `config/` | Typed environment parsing, D-drive/DATA_DIR paths, safe defaults |
| `db/` | SQLite connection, migration runner, verified pre-migration backup, encryption helpers |
| `middleware/` | `requireAuth`, `requireAccountScope`, `errorHandler`, `rateLimiters`, raw body capture for webhooks |
| `modules/auth/` | User login, HttpOnly cookie + Bearer JWT, password change, optional TOTP 2FA, API keys |
| `modules/accounts/` | Multi-account management, Instagram Login OAuth, token lifecycle & auto-refresh, health checks, pause/resume |
| `modules/media/` | Media library, folders, deduplication (SHA-256/size+name), usage history, safe reference checks before deletion |
| `modules/captions/` | Caption pools, folders, dynamic variables (`{{product_name}}`, etc.), keyword-automation mismatch warnings, non-repeat rotation |
| `modules/scheduling/` | Smart Schedule engine (7 selection modes, cooldowns, IANA timezone UTC conversion, batch transactions, templates) |
| `modules/publishing/` | Instagram Reels/Feed container creation, polling, `media_publish`, container reconciliation, post-publish automation auto-attach |
| `modules/webhooks/` | Meta webhook verification, signature check, fast durable ingestion, deduplication, dead-letter & replay |
| `modules/automation/` | Rule matching, Quick Comment-to-DM wizard compiler, visual flow graph compiler, immutable versions, execution engine |
| `modules/eligibility/` | Centralized outbound messaging gate (account active, token valid, 24h window, 7d private-reply limit, opt-out, human takeover, idempotency key) |
| `modules/inbox/` | Unified 3-column inbox, conversation threads, saved responses, human takeover, read/unread & status management |
| `modules/contacts/` | Account-scoped Instagram CRM, IGSID isolation, tags, custom fields, consent/opt-out ledger, CSV export |
| `modules/products/` | Product catalog, FAQ/pricing/shipping attributes, UTM link builder, `/r/:code` redirect tracker with bot filtering |
| `modules/analytics/` | Real DB + IG Insights aggregation, funnel calculation with explicit numerators/denominators, CSV/printable exports |
| `modules/shopify/` | Optional Shopify OAuth/token product sync, order webhook signature verification, transparent attribution |
| `modules/notifications/` | In-app notification center, Telegram, Discord, grouped alerts, preferences |
| `modules/workers/` | Durable DB job runner (`background_jobs`), atomic lease claiming, heartbeats, backoff, graceful shutdown, overdue policies |
| `integrations/` | Swappable `InstagramClient` (live `graph.instagram.com/v26.0` vs deterministic mock adapter for tests) & `CloudinaryClient` |

---

## 4. Account Isolation & Concurrency Model

1. **Credentials & Data Isolation**:
   - Every operational table (`media_folders`, `media_assets`, `caption_pools`, `schedule_batches`, `scheduled_posts`, `automations`, `contacts`, `conversations`, `messages`, `link_clicks`, `webhook_events`) carries `instagram_account_id` (FK to `instagram_accounts.id`).
   - Background workers **always** resolve credentials from the record's persisted `instagram_account_id`, never from a UI header (`X-Profile-ID`) or global fallback.
   - Contacts are scoped uniquely by `(instagram_account_id, ig_scoped_user_id)` — users are never merged across accounts by username.

2. **Durable Job Infrastructure**:
   - All scheduled publishing, delayed automation steps, token refreshes, webhook processing, and insights syncs execute through `background_jobs` / `scheduled_posts` with atomic `UPDATE ... WHERE id = ? AND lease_owner IS NULL` claiming.
   - Per-account concurrency limits prevent one busy account from starving others.
   - Graceful `SIGINT`/`SIGTERM` stops claiming new jobs, waits for in-flight HTTP calls to finish or records clean checkpoint state, and releases leases cleanly.
