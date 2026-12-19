# Feature Matrix — PostQueue V3

**Status Legend:**
- **Implemented & Tested:** Code complete and verified in automated tests.
- **Implemented (Awaiting Credentials/App Review):** Backend/UI built against official Meta/Shopify specs; live execution requires external app credentials / Meta App Review.
- **Pending:** Scheduled in upcoming implementation phases.
- **Restricted / Unsupported by Official IG API:** Explicitly gated or excluded per Meta platform rules.

---

## 1. PostQueue v2 Feature Parity Checklist

| Feature | v2 Status | V3 Status | Notes |
| --- | --- | --- | --- |
| App login & password change | Implemented | Pending (Phase 3) | Upgraded to HttpOnly cookie + JWT + rate limiting |
| Multi-profile isolation (`X-Profile-ID`) | Implemented | Pending (Phase 3) | Upgraded to `instagram_accounts` + strict job isolation |
| AES-256-GCM token encryption | Implemented | Pending (Phase 3) | Preserved & compatible with v2 `TOKEN_ENCRYPTION_KEY` |
| Single & bulk Cloudinary uploads | Implemented | Pending (Phase 5) | Added progress, cancellation, concurrency, retries |
| Video folders & folder uploads | Implemented | Pending (Phase 5) | Scoped `UNIQUE(account_id, name)`, nested support, cascade cleanup |
| Manual "Post now" | Implemented | Pending (Phase 5) | Routed through centralized job manager |
| Automated 15s scheduler & retries | Implemented (buggy) | Pending (Phase 5) | Atomic leasing, reachable backoff, auth-fail pause |
| Smart Schedule + caption pool | Implemented (buggy) | Pending (Phase 6) | Fixed UTC/midnight/repetition bugs + 7 selection modes |
| Logs & Telegram/Discord notifications | Implemented | Pending (Phase 3/12) | Added secret redaction, in-app notifications, preferences |
| Verified DB backup & v2 migration | Implemented | Pending (Phase 3) | Preserved with pre/post count & decrypt verification |
| `/api/health` & `/healthz` | Implemented | Pending (Phase 3) | Extended with worker, webhook, DB & backlog diagnostics |

---

## 2. Instagram API & Manychat-Equivalent Automation Matrix

| Capability | Official IG API Support | V3 Plan Status | Meta Permission / External Prerequisite |
| --- | --- | --- | --- |
| **Instagram Login OAuth** | Supported (`www.instagram.com/oauth/authorize`) | Pending (Phase 4) | Meta App + Instagram API with Instagram Login product + Redirect URI |
| **60-Day Long-Lived Token & Auto-Refresh** | Supported (`graph.instagram.com/access_token`, `refresh_access_token`) | Pending (Phase 4) | `INSTAGRAM_APP_SECRET` |
| **Reels & Video Publishing** | Supported (`/{id}/media`, `/{id}/media_publish`) | Pending (Phase 5) | `instagram_business_basic`, `instagram_business_content_publish` |
| **Comment-to-DM (Private Reply)** | Supported (`POST /{id}/messages` with `recipient.comment_id`) | Pending (Phase 7) | `instagram_business_manage_comments`, `instagram_business_manage_messages`, `comments` webhook; **1 reply/comment within 7 days** |
| **Public Comment Reply** | Supported (`POST /{comment_id}/replies`) | Pending (Phase 7) | `instagram_business_manage_comments` |
| **Quick Replies & Postback Buttons** | Supported in DM & Private Reply | Pending (Phase 7) | `instagram_business_manage_messages`, `messages` + `messaging_postbacks` webhooks |
| **Website Link Buttons (`web_url`)** | Supported in Button/Generic Templates | Pending (Phase 7) | Note: clicking `web_url` does **not** open the 24h DM window |
| **DM Keyword Triggers & FAQs** | Supported via `messages` webhook | Pending (Phase 8) | `instagram_business_manage_messages` |
| **Story Replies** | Supported via `messages` webhook (`reply_to.story`) | Pending (Phase 8) | `instagram_business_manage_messages` |
| **Story Mentions** | Supported via `mentions` webhook (requires Facebook Login for Business / Page link on some Meta app setups) | Pending (Phase 8) | Flagged with explicit Meta setup requirement if IG-Login-only app lacks `mentions` |
| **Live Comments Private Reply** | Supported *only during active Live stream* via `live_comments` webhook | Pending (Phase 8) | `live_comments` webhook |
| **24-Hour Messaging Window Enforcement** | Enforced by Meta | Pending (Phase 7) | Centralized Eligibility Gate blocks expired automated sends |
| **Human Agent 7-Day Window** | Supported only for manually written human replies (`HUMAN_AGENT` tag) | Pending (Phase 10) | Meta App Review for `HUMAN_AGENT` where applicable |
| **Unsolicited Cold DMs / Arbitrary User Scraping** | **Prohibited / Unsupported** | **Not Implemented (Blocked)** | Prohibited by Instagram Platform Policy |
| **Auto-DM New Followers (without inbound DM/comment)** | **Unsupported in Official API** | **Disabled with Explanation** | No official IG endpoint permits unprompted DMs on follow |
| **Media Insights (Views, Reach, Likes, Saves)** | Supported (`/{media_id}/insights`) | Pending (Phase 12) | `instagram_business_manage_insights` |
