# Deployment & Local Windows Setup Guide — PostQueue V3

## 1. Local Windows 11 Setup (D Drive)

All source code, dependencies, caches, and databases remain on `D:\Projects\PostQueue-V3` to preserve `C:` drive space.

```powershell
# 1. Navigate to workspace
Set-Location D:\Projects\PostQueue-V3

# 2. Ensure npm cache is on D: drive (already configured in .npmrc)
$env:npm_config_cache = "D:\Projects\PostQueue-V3\.npm-cache"
$env:PLAYWRIGHT_BROWSERS_PATH = "D:\Projects\PostQueue-V3\.pw-browsers"

# 3. Install dependencies
npm install

# 4. Copy environment template and fill in values
Copy-Item .env.example .env

# 5. Build client & server
npm run build

# 6. Start locally
npm start
# → http://localhost:3000
```

For development with hot reload:
```powershell
npm run dev
```

---

## 2. Railway Deployment (Separate Staging/V3 Service)

> **Important:** Do NOT overwrite your existing production Railway service or database until you have verified V3 on a staging service or copy of `postqueue.db`.

1. **Create a new Railway service** pointing to your V3 branch (`feature/postqueue-v3` or a separate repository).
2. **Attach a Persistent Volume**:
   - Mount path: `/app/data`
   - Env var: `DATA_DIR=/app/data`
3. **Set Required Environment Variables**:
   - `NODE_ENV=production`
   - `APP_URL=https://your-v3-domain.up.railway.app`
   - `JWT_SECRET` (64+ random hex chars)
   - `TOKEN_ENCRYPTION_KEY` (same key if migrating an existing `postqueue.db`!)
   - `ADMIN_USERNAME` & `ADMIN_PASSWORD` (used only on initial empty DB boot)
   - `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
   - `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `META_APP_SECRET`, `INSTAGRAM_REDIRECT_URI`, `INSTAGRAM_WEBHOOK_VERIFY_TOKEN`
4. **Build & Start Commands** (configured in `railway.toml`):
   - Build: `npm ci && npm run build`
   - Start: `node dist/server/index.js`
   - Healthcheck: `/healthz` (and detailed `/api/health`)

---

## 3. Database Migration, Backup & Rollback

1. **Automatic Verified Backup**: Whenever `postqueue.db` contains a v1/v2 schema, startup runs `createVerifiedBackup()` to `DATA_DIR/backups/premigration-<timestamp>.db` and verifies readability before touching any table.
2. **Zero Deletion**: Original v2 tables/backups are never deleted automatically.
3. **Rollback Procedure**:
   - Stop the Railway service / local Node process.
   - Restore the verified pre-migration backup:
     ```powershell
     Copy-Item D:\Projects\PostQueue-V3\data\backups\premigration-<ts>.db D:\Projects\PostQueue-V3\data\postqueue.db -Force
     ```
   - Redeploy the v2 commit (`main`) if rolling back code.

---

## 4. Estimated Operating Costs (Monthly)

- **Railway Hobby Plan + 1 Volume (`/app/data`)**: ~\$5–\$10/month (single Node.js service with SQLite WAL, zero Postgres/Redis add-on fees).
- **Cloudinary**: Free tier (25 credits/mo) or Plus (~\$89/mo if storing hundreds of large HD Reels simultaneously — deleting already-published Reels after retention keeps usage minimal).
- **Meta Instagram API**: \$0 (official Graph API access is free once App Review is approved).
