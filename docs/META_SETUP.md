# Meta Developer Setup Guide — PostQueue V3 (Unified Login)

This guide separates **one-time external configuration** in the Meta Developer Dashboard from **automated code** inside PostQueue V3.

---

## 1. Automated by PostQueue V3 (No Manual Token Pasting)
- Generating single-use OAuth `state` and persisting short-lived `oauth_sessions`
- Redirecting to `https://www.facebook.com/{version}/dialog/oauth` with `client_id`, `config_id`, `redirect_uri`, `response_type=code`, and `override_default_response_type=true`
- Exchanging `code` on the backend via `GET https://graph.facebook.com/{version}/oauth/access_token`
- Inspecting token validity & granted permissions (`/debug_token`, `/me/permissions`)
- Discovering authorized Instagram Business/Creator accounts via `/me/assigned_instagram_accounts` and `/me/accounts?fields=instagram_business_account{...}`
- Encrypting tokens with AES-256-GCM before SQLite persistence
- Verifying webhook hub challenge (`GET /api/webhooks/instagram`) and `X-Hub-Signature-256` (`POST /api/webhooks/instagram`)
- Handling Meta Deauthorization & Data Deletion callbacks

---

## 2. One-Time External Setup in Meta Developer Dashboard

1. **Open your Meta App** at [developers.facebook.com](https://developers.facebook.com).
2. **Configure Unified Login (`META_LOGIN_CONFIG_ID`)**:
   - Open **Instagram API → API setup with Unified login → Configure your app** (or **Facebook Login for Business → Configurations**).
   - Create / select a Configuration containing these permissions:
     - `instagram_basic`
     - `instagram_manage_messages`
     - `instagram_manage_comments`
     - `instagram_content_publish`
     - `instagram_manage_insights`
   - Copy the **Configuration ID** → set it as `META_LOGIN_CONFIG_ID` in Railway/local `.env`.
   - Copy your **App ID** → `META_APP_ID` and **App Secret** → `META_APP_SECRET`.
3. **Valid OAuth Redirect URIs**:
   - Under **Facebook Login for Business → Settings → Valid OAuth Redirect URIs**, add:
     - Production Railway: `https://postqueue-v3-production.up.railway.app/api/oauth/instagram/callback`
     - Local development: `http://localhost:3000/api/oauth/instagram/callback`
4. **Configure Webhooks**:
   - **Callback URL**: `https://postqueue-v3-production.up.railway.app/api/webhooks/instagram`
   - **Verify Token**: exact value of `INSTAGRAM_WEBHOOK_VERIFY_TOKEN`
   - Subscribe to fields: `comments`, `messages`, `messaging_postbacks`, `message_reactions`, `live_comments` (and `mentions` where available).
5. **App Review & Compliance URLs**:
   - **Privacy Policy URL**: `https://postqueue-v3-production.up.railway.app/privacy`
   - **Terms of Service URL**: `https://postqueue-v3-production.up.railway.app/terms`
   - **Data Deletion URL**: `https://postqueue-v3-production.up.railway.app/data-deletion` (callback: `/api/webhooks/meta/data-deletion`)
   - **Deauthorize Callback URL**: `https://postqueue-v3-production.up.railway.app/api/webhooks/meta/deauthorize`
   - **Business Verification** and **App Review** for Advanced Access are required before non-tester public accounts can authorize.

---

## 3. Exact Railway Environment Variables for Unified Login

- `APP_URL=https://postqueue-v3-production.up.railway.app`
- `META_APP_ID=<your Meta App ID>`
- `META_APP_SECRET=<your Meta App Secret>`
- `META_LOGIN_CONFIG_ID=<Configuration ID from Unified Login>`
- `INSTAGRAM_REDIRECT_URI=https://postqueue-v3-production.up.railway.app/api/oauth/instagram/callback`
- `INSTAGRAM_WEBHOOK_VERIFY_TOKEN=<your webhook verify token>`
- `INSTAGRAM_GRAPH_VERSION=v26.0`
