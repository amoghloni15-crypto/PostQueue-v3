# Meta Developer Setup Guide — PostQueue V3

This guide separates **one-time external configuration** you perform in the Meta Developer Dashboard from **automated code** already implemented inside PostQueue V3.

---

## 1. Automated by PostQueue V3 (No Manual Steps Needed)
- Generating single-use OAuth `state` + PKCE `code_verifier`
- Redirecting to `https://www.instagram.com/oauth/authorize`
- Exchanging `code` → short-lived token (`https://api.instagram.com/oauth/access_token`)
- Exchanging short-lived → 60-day long-lived token (`https://graph.instagram.com/access_token?grant_type=ig_exchange_token`)
- Automatic background refresh before expiry (`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token`)
- Encrypting tokens with AES-256-GCM before DB persistence
- Subscribing connected accounts to webhook fields (`POST /{ig_user_id}/subscribed_apps`)
- Verifying webhook hub challenge (`GET /api/webhooks/instagram`) and `X-Hub-Signature-256` (`POST /api/webhooks/instagram`)
- Handling Meta Deauthorization & Data Deletion callbacks

---

## 2. One-Time External Setup in Meta Developer Dashboard

1. **Create / Configure Meta App**
   - Go to [developers.facebook.com](https://developers.facebook.com) → **My Apps** → **Create App**.
   - Select **Other** / **Business** (or the **Instagram** use case) so you can add the **Instagram** product.
2. **Add Instagram Product ("Instagram API with Instagram Login")**
   - Open **App Dashboard → Products → Instagram → API setup with Instagram login**.
   - Copy your **Instagram App ID** (`INSTAGRAM_APP_ID`) and **Instagram App Secret** (`INSTAGRAM_APP_SECRET`).
   - Also record your main **Meta App Secret** (`META_APP_SECRET`, often needed for `X-Hub-Signature-256` verification if different from Instagram App Secret).
3. **Configure OAuth Redirect URIs**
   - Under **Set up Instagram business login → Valid OAuth Redirect URIs**, add:
     - Local dev: `http://localhost:3000/api/oauth/instagram/callback`
     - Production (Railway/custom domain): `https://<your-domain>/api/oauth/instagram/callback`
4. **Configure Webhooks**
   - Under **Configure Webhooks**, set:
     - **Callback URL**: `https://<your-domain>/api/webhooks/instagram`
     - **Verify Token**: the exact random string you set in `INSTAGRAM_WEBHOOK_VERIFY_TOKEN`
   - Subscribe to fields: `comments`, `messages`, `messaging_postbacks`, `message_reactions`, `live_comments` (and `mentions` where available).
5. **Required Scopes & App Review**
   - Development Mode: Works immediately for **Instagram Tester accounts** added under **App Roles → Roles → Instagram Testers** (each tester must accept the invite in Instagram Settings → Apps and websites → Tester invites).
   - Live / Public Mode (for any Instagram Business/Creator account): Submit App Review for Advanced Access on:
     - `instagram_business_basic`
     - `instagram_business_content_publish`
     - `instagram_business_manage_comments`
     - `instagram_business_manage_messages`
     - `instagram_business_manage_insights` (for analytics)
   - Meta requires:
     - **Privacy Policy URL** (PostQueue V3 serves `/privacy`)
     - **Terms of Service URL** (PostQueue V3 serves `/terms`)
     - **Data Deletion Instructions / Callback URL** (PostQueue V3 serves `/data-deletion` and `POST /api/webhooks/meta/data-deletion`)
     - **Deauthorize Callback URL** (`POST /api/webhooks/meta/deauthorize`)
   - **Business Verification**: Required by Meta before granting Advanced Access to live accounts.
6. **Instagram Account Prerequisites**
   - Connected accounts must be **Instagram Business** or **Creator** accounts (personal accounts are rejected by Meta with a clear explanation in PostQueue V3).
   - In the Instagram mobile app on each account: **Settings → Messages and story replies → Message controls → Allow access to messages** must be toggled **ON** for connected tools.

---

## 3. Environment Variables to Set
See `.env.example` for the full list (`INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `META_APP_SECRET`, `INSTAGRAM_REDIRECT_URI`, `INSTAGRAM_WEBHOOK_VERIFY_TOKEN`, `TOKEN_ENCRYPTION_KEY`).
