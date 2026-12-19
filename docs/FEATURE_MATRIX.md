# Feature Matrix — PostQueue V3

**Updated:** 2026-12-20 (Final V3 Delivery Verification)

---

## 1. PostQueue v2 Feature Parity Checklist

| Feature | v2 Status | V3 Status | Verification |
| --- | --- | --- | --- |
| App login & password change | Implemented | **Implemented & Tested** | `auth` routes + HttpOnly cookie + JWT + bcrypt + rate limiter |
| Multi-profile isolation (`X-Profile-ID`) | Implemented | **Implemented & Tested** | `instagram_accounts` + `X-Account-ID` (`X-Profile-ID` alias) + worker account binding |
| AES-256-GCM token encryption | Implemented | **Implemented & Tested** | Compatible with v2 `TOKEN_ENCRYPTION_KEY`; verified in migration test |
| Single & bulk Cloudinary uploads | Implemented | **Implemented & Tested** | Concurrent XHR uploader with progress, cancel, retry, SHA-256 dedup |
| Video folders & folder uploads | Implemented | **Implemented & Tested** | Scoped `UNIQUE(account_id, name)`, nested support, cascade unlinking |
| Manual "Post now" | Implemented | **Implemented & Tested** | Routed via centralized `PublishingService` with atomic claiming |
| Automated 15s scheduler & retries | Implemented (buggy) | **Implemented & Tested** | Fixed all 12 bugs: atomic leasing, reachable backoff, container reconciliation, `publishing_started_at` recovery |
| Smart Schedule + caption pool | Implemented (buggy) | **Implemented & Tested** | Luxon UTC/midnight/leap-year safe, 7 selection modes, 600-unique-video test verified |
| Logs & Telegram/Discord notifications | Implemented | **Implemented & Tested** | Secret redaction + grouped in-app notifications + Telegram/Discord |
| Verified DB backup & v2 migration | Implemented | **Implemented & Tested** | Verified pre-migration `db.backup()` + post-migration count & token checks |
| `/api/health` & `/healthz` | Implemented | **Implemented & Tested** | Includes DB, worker heartbeat, backlog, failed count, webhook & service status |

---

## 2. Instagram API & Manychat-Equivalent Automation Matrix

| Capability | Official IG API Support | V3 Status | Notes / External Requirements |
| --- | --- | --- | --- |
| **Instagram Login OAuth** | Supported (`www.instagram.com/oauth/authorize`) | **Implemented (Awaiting Meta App Keys)** | Tested end-to-end with `MockInstagramClient`; requires `INSTAGRAM_APP_ID` & `INSTAGRAM_APP_SECRET` |
| **60-Day Long-Lived Token & Auto-Refresh** | Supported (`graph.instagram.com`) | **Implemented & Tested (Mocked)** | Automated 6h refresh worker + per-account lock + revocation detection |
| **Reels & Video Publishing** | Supported (`/{id}/media`, `/{id}/media_publish`) | **Implemented (Awaiting Live Account)** | Tested with `MockInstagramClient` + container reconciliation |
| **Comment-to-DM (Private Reply)** | Supported (`recipient.comment_id`, 1 per comment within 7d) | **Implemented (Awaiting App Review)** | Enforced by centralized `EligibilityService`; tested across Scenarios 29–39 |
| **Public Comment Reply** | Supported (`POST /{comment_id}/replies`) | **Implemented (Awaiting App Review)** | Rotating variations + fallback only if private reply fails |
| **Quick Replies & Postback Buttons** | Supported | **Implemented (Awaiting App Review)** | Opens 24h window when customer taps/replies |
| **Website Link Buttons (`web_url`)** | Supported | **Implemented & Tested** | Explicitly treated as NOT opening the 24h DM window |
| **DM Keyword Triggers, FAQs & STOP Opt-Out** | Supported via `messages` webhook | **Implemented & Tested (Mocked)** | Echo-loop prevention + `STOP` opt-out ledger |
| **Story Replies** | Supported via `messages` (`reply_to.story`) | **Implemented (Awaiting App Review)** | Normalized in `WebhookService` |
| **Story Mentions** | Supported via `mentions` webhook | **Implemented (Requires Meta Setup)** | Normalized in `WebhookService`; depends on Meta app webhook subscription |
| **Live Comments Private Reply** | Supported *only during live stream* | **Implemented (Awaiting Live Test)** | Normalized for `live_comments` webhook |
| **24-Hour Messaging Window & Human Agent 7d Tag** | Enforced by Meta | **Implemented & Tested** | `EligibilityService` enforces 24h window for automation & `HUMAN_AGENT` for human replies |
| **Visual Flow Builder (`@xyflow/react`)** | Internal | **Implemented & Tested** | Immutable published versions, cycle validation, local simulator, dark mode verified |
| **Unified 3-Column Inbox & CRM** | Internal + IG Send API | **Implemented & Tested** | Human takeover pauses automation; account-scoped contacts |
| **Product Library & `/r/:slug` Tracking** | Internal | **Implemented & Tested** | UTM builder, bot filtering, no PII in tracking URLs, no open redirects |
| **Optional Shopify Integration** | Official Shopify Admin + Webhooks | **Implemented (Awaiting Shop Token)** | HMAC order webhook verification & UTM attribution tested |
| **Auto-DM New Followers / Unsolicited DMs** | **Unsupported by Official IG API** | **Not Implemented (Blocked)** | Prohibited by Instagram Platform Policy |
