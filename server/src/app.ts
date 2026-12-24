import express, { Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { config } from './config/env';
import { SqliteDatabase } from './db/sqliteCompat';
import { createAuthMiddleware, AuthedRequest, SESSION_COOKIE_NAME, signSessionToken, writeAuditLog } from './middleware/auth';
import { NotificationService } from './modules/notifications/notificationService';
import { AccountService } from './modules/accounts/accountService';
import { MediaService } from './modules/media/mediaService';
import { CaptionService } from './modules/captions/captionService';
import { SchedulingService } from './modules/scheduling/schedulingService';
import { PublishingService } from './modules/publishing/publishingService';
import { EligibilityService } from './modules/eligibility/eligibilityService';
import { ContactService } from './modules/contacts/contactService';
import { InboxService } from './modules/inbox/inboxService';
import { ProductService } from './modules/products/productService';
import { AutomationEngine } from './modules/automation/automationEngine';
import { compileQuickWizardToGraph, validateFlowGraph } from './modules/automation/flowValidator';
import { WebhookService } from './modules/webhooks/webhookService';
import { AnalyticsService } from './modules/analytics/analyticsService';
import { ShopifyService } from './modules/shopify/shopifyService';
import { WorkerRunner } from './modules/workers/workerRunner';
import { computeFileSha256, getCloudinaryClient } from './integrations/cloudinaryClient';
import { getInstagramClient } from './integrations/instagramClient';
import { logger } from './utils/logger';

export interface AppServices {
  db: SqliteDatabase;
  notifications: NotificationService;
  accounts: AccountService;
  media: MediaService;
  captions: CaptionService;
  scheduling: SchedulingService;
  publishing: PublishingService;
  eligibility: EligibilityService;
  contacts: ContactService;
  inbox: InboxService;
  products: ProductService;
  automation: AutomationEngine;
  webhooks: WebhookService;
  analytics: AnalyticsService;
  shopify: ShopifyService;
  workers: WorkerRunner;
}

function pStr(v: string | string[] | undefined): string {
  if (Array.isArray(v)) return v[0] || '';
  return v || '';
}

function pInt(v: string | string[] | undefined): number {
  return parseInt(pStr(v), 10);
}

export function createApp(
  db: SqliteDatabase,
  opts: { backupDir?: string; tmpDir?: string; publicDir?: string } = {}
): { app: express.Express; services: AppServices } {
  const backupDir = opts.backupDir || config.backupDir;
  const tmpDir = opts.tmpDir || config.tmpDir;
  const publicDir = opts.publicDir || path.resolve(__dirname, '../../dist/public');
  fs.mkdirSync(tmpDir, { recursive: true });

  const notifications = new NotificationService(db);
  const accounts = new AccountService(db, notifications);
  const media = new MediaService(db);
  const captions = new CaptionService(db);
  const scheduling = new SchedulingService(db);
  const publishing = new PublishingService(db, accounts, notifications);
  const eligibility = new EligibilityService(db, accounts);
  const contacts = new ContactService(db);
  const inbox = new InboxService(db, accounts, eligibility);
  const products = new ProductService(db);
  const automation = new AutomationEngine(
    db,
    accounts,
    eligibility,
    contacts,
    inbox,
    products
  );
  const webhooks = new WebhookService(db, accounts, automation);
  const analytics = new AnalyticsService(db, accounts);
  const shopify = new ShopifyService(db, products);
  const workers = new WorkerRunner(
    db,
    backupDir,
    publishing,
    webhooks,
    accounts,
    automation
  );

  const services: AppServices = {
    db,
    notifications,
    accounts,
    media,
    captions,
    scheduling,
    publishing,
    eligibility,
    contacts,
    inbox,
    products,
    automation,
    webhooks,
    analytics,
    shopify,
    workers,
  };

  const { requireAuth, requireAccount } = createAuthMiddleware(db);

  const app = express();
  app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
  app.use(
    cors({
      origin: config.isProd ? [config.appUrl] : true,
      credentials: true,
    })
  );
  app.use(cookieParser());
  app.use(
    express.json({
      limit: '2mb',
      verify: (req: AuthedRequest, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 25,
    skip: () => config.isTest,
    message: { ok: false, error: 'Too many login attempts — wait 15 minutes' },
  });

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, tmpDir),
      filename: (_req, file, cb) => {
        const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
        cb(null, `${Date.now()}_${safe}`);
      },
    }),
    limits: { fileSize: 4 * 1024 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      if (file.mimetype.startsWith('video/')) cb(null, true);
      else cb(new Error('Only video files (MP4, MOV) are accepted'));
    },
  });

  // ── Health & Compliance Routes ──────────────────────────────────────────────
  app.get('/healthz', (_req, res) => res.send('ok'));

  app.get('/api/health', (_req, res) => {
    const hb = publishing.getLastHeartbeat();
    const stale = Date.now() - hb > 60_000;
    const backlog = (
      db
        .prepare("SELECT COUNT(*) as n FROM scheduled_posts WHERE status = 'scheduled'")
        .get() as { n: number }
    ).n;
    const failedCount = (
      db
        .prepare("SELECT COUNT(*) as n FROM scheduled_posts WHERE status IN ('failed','needs_review')")
        .get() as { n: number }
    ).n;
    const lastWebhook = db
      .prepare(
        "SELECT processed_at FROM webhook_events WHERE status = 'processed' ORDER BY id DESC LIMIT 1"
      )
      .get() as { processed_at: string } | undefined;

    const metaAppId =
      process.env.META_APP_ID ||
      process.env.FB_APP_ID ||
      process.env.INSTAGRAM_APP_ID ||
      config.instagram.metaAppId;
    const metaAppSecret =
      process.env.META_APP_SECRET ||
      process.env.FB_APP_SECRET ||
      process.env.INSTAGRAM_APP_SECRET ||
      config.instagram.metaAppSecret;
    const loginConfigId =
      process.env.META_LOGIN_CONFIG_ID || config.instagram.loginConfigId;

    res.json({
      ok: true,
      status: stale ? 'degraded' : 'healthy',
      version: '3.0.0',
      uptime: Math.floor(process.uptime()),
      lastHeartbeat: new Date(hb).toISOString(),
      schedulerStale: stale,
      activeJobs: publishing.getActiveCount(),
      scheduledBacklog: backlog,
      failedCount,
      lastSuccessfulWebhook: lastWebhook?.processed_at || null,
      cloudinaryConfigured: getCloudinaryClient().isConfigured(),
      instagramOAuthConfigured: Boolean(metaAppId && metaAppSecret && loginConfigId),
      shopifyConfigured: shopify.isConfigured(),
    });
  });

  app.get('/privacy', (_req, res) => {
    res.type('html').send(
      `<!doctype html><html><body style="font-family:Inter,sans-serif;max-width:720px;margin:48px auto;padding:0 20px;color:#191C1A"><h1>PostQueue Privacy Policy</h1><p>PostQueue stores only authorized Instagram Business/Creator tokens (encrypted with AES-256-GCM), scheduled media metadata, and account-scoped interaction records required to deliver user-configured publishing and replies. We do not sell or share data with third parties.</p></body></html>`
    );
  });

  app.get('/terms', (_req, res) => {
    res.type('html').send(
      `<!doctype html><html><body style="font-family:Inter,sans-serif;max-width:720px;margin:48px auto;padding:0 20px;color:#191C1A"><h1>PostQueue Terms of Service</h1><p>Use of PostQueue requires compliance with Meta Platform Terms and Instagram Community Guidelines.</p></body></html>`
    );
  });

  app.get('/data-deletion', (_req, res) => {
    res.type('html').send(
      `<!doctype html><html><body style="font-family:Inter,sans-serif;max-width:720px;margin:48px auto;padding:0 20px;color:#191C1A"><h1>PostQueue Data Deletion Instructions</h1><p>To revoke access and delete stored account data, open Settings → Instagram Accounts → Remove Account inside PostQueue, or remove PostQueue from Instagram Settings → Apps and websites. All tokens and associated records can be purged immediately.</p></body></html>`
    );
  });

  app.post('/api/webhooks/meta/deauthorize', (req, res) => {
    logger.info('Received Meta deauthorize callback', null, { hasBody: Boolean(req.body) });
    res.json({ ok: true });
  });

  app.post('/api/webhooks/meta/data-deletion', (req, res) => {
    const code = crypto.randomBytes(8).toString('hex');
    logger.info('Received Meta data deletion callback', null, { confirmationCode: code });
    res.json({ url: `${config.appUrl}/data-deletion`, confirmation_code: code });
  });

  // ── Tracked Product Link Redirector (/r/:slug) ──────────────────────────────
  app.get('/r/:slug', (req, res) => {
    const out = products.resolveRedirectAndTrack(pStr(req.params.slug), {
      userAgent: req.get('user-agent'),
      ip: req.ip,
      referrer: req.get('referer'),
    });
    if (!out.ok || !out.redirectUrl) {
      res.status(out.status || 404).send(out.error || 'Link not found');
      return;
    }
    res.redirect(302, out.redirectUrl);
  });

  // ── Official Meta Instagram Webhooks ────────────────────────────────────────
  app.get('/api/webhooks/instagram', (req, res) => {
    const result = webhooks.verifyChallenge(req.query as Record<string, unknown>);
    if (result.ok) {
      res.status(200).send(result.challenge);
    } else {
      res.status(403).send('Forbidden');
    }
  });

  app.post('/api/webhooks/instagram', (req: AuthedRequest, res) => {
    const sig = req.get('x-hub-signature-256');
    const raw = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
    if (!webhooks.verifySignature(raw, sig)) {
      res.status(401).json({ ok: false, error: 'Invalid webhook signature' });
      return;
    }
    const ingested = webhooks.ingestMetaWebhook((req.body || {}) as Record<string, unknown>);
    res.status(200).json({ ok: true, ...ingested });
    // Process asynchronously after fast 200 OK acknowledgment
    setImmediate(() => {
      void webhooks.processPendingEvents(25);
    });
  });

  // ── Optional Shopify Order Webhook ──────────────────────────────────────────
  app.post('/api/webhooks/shopify/orders', (req: AuthedRequest, res) => {
    const hmac = req.get('x-shopify-hmac-sha256');
    const raw = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
    if (!shopify.verifyOrderWebhook(raw, hmac)) {
      res.status(401).json({ ok: false, error: 'Invalid Shopify signature' });
      return;
    }
    const out = shopify.ingestOrderWebhook((req.body || {}) as Record<string, unknown>);
    res.json({ ok: true, ...out });
  });

  // ── Auth Routes ─────────────────────────────────────────────────────────────
  app.post('/api/auth/login', loginLimiter, (req: Request, res: Response) => {
    const { username, password } = req.body || {};
    if (!username || !password) {
      res.status(400).json({ ok: false, error: 'Username and password required' });
      return;
    }
    const user = db
      .prepare('SELECT * FROM users WHERE username = ?')
      .get(String(username).trim()) as
      | { id: number; username: string; password_hash: string; role: string }
      | undefined;

    if (!user || !bcrypt.compareSync(String(password), user.password_hash)) {
      res.status(401).json({ ok: false, error: 'Invalid credentials' });
      return;
    }

    db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(user.id);
    const token = signSessionToken({
      id: user.id,
      username: user.username,
      role: user.role,
      workspaceId: 1,
    });

    res.cookie(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.isProd,
      maxAge: 30 * 86_400_000,
    });
    writeAuditLog(db, {
      userId: user.id,
      action: 'auth.login',
      resourceType: 'user',
      resourceId: String(user.id),
      ipAddress: req.ip,
    });
    res.json({ ok: true, token, username: user.username, role: user.role });
  });

  app.post('/api/auth/logout', (_req, res) => {
    res.clearCookie(SESSION_COOKIE_NAME);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ ok: true, user: req.user });
  });

  app.post('/api/auth/change-password', requireAuth, (req: AuthedRequest, res) => {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword || String(newPassword).length < 8) {
      res.status(400).json({ ok: false, error: 'New password must be at least 8 characters' });
      return;
    }
    const user = db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(req.user!.id) as { id: number; password_hash: string } | undefined;
    if (!user || !bcrypt.compareSync(String(currentPassword), user.password_hash)) {
      res.status(401).json({ ok: false, error: 'Current password incorrect' });
      return;
    }
    const nextHash = bcrypt.hashSync(String(newPassword), 12);
    db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?").run(
      nextHash,
      user.id
    );
    writeAuditLog(db, {
      userId: user.id,
      action: 'auth.change_password',
      resourceType: 'user',
      resourceId: String(user.id),
      ipAddress: req.ip,
    });
    res.json({ ok: true, message: 'Password updated' });
  });

  // ── Meta Unified Login OAuth Routes ─────────────────────────────────────────
  app.get('/api/oauth/instagram/start', requireAuth, (req, res) => {
    const reconnectId = req.query.reconnectAccountId
      ? parseInt(String(req.query.reconnectAccountId), 10)
      : null;
    try {
      const flow = accounts.startOAuthFlow({
        workspaceId: 1,
        reconnectAccountId: reconnectId,
      });
      res.json({ ok: true, ...flow });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  });

  app.get('/api/oauth/instagram/callback', async (req, res) => {
    const out = await accounts.handleOAuthCallback({
      code: typeof req.query.code === 'string' ? req.query.code : undefined,
      state: typeof req.query.state === 'string' ? req.query.state : undefined,
      error: typeof req.query.error === 'string' ? req.query.error : undefined,
      errorReason:
        typeof req.query.error_reason === 'string' ? req.query.error_reason : undefined,
      errorDescription:
        typeof req.query.error_description === 'string'
          ? req.query.error_description
          : undefined,
    });

    if (req.get('accept')?.includes('application/json')) {
      res.status(out.ok ? 200 : 400).json(out);
      return;
    }

    const base =
      !config.isProd && req.get('x-forwarded-host')?.includes('5173')
        ? 'http://localhost:5173'
        : '';
    if (out.ok) {
      res.redirect(
        `${base}/accounts?oauth=success&accountId=${out.account?.id || ''}&count=${out.accounts?.length || 1}`
      );
    } else {
      res.redirect(
        `${base}/accounts?oauth=error&code=${encodeURIComponent(out.errorCode || 'ERROR')}&message=${encodeURIComponent(out.error || 'OAuth failed')}`
      );
    }
  });

  // ── Accounts & Legacy Profiles Routes ───────────────────────────────────────
  app.get('/api/accounts', requireAuth, (_req, res) => {
    res.json(accounts.listAccounts(true));
  });
  app.get('/api/profiles', requireAuth, (_req, res) => {
    res.json(accounts.listAccounts(true));
  });

  app.get('/api/accounts/:id', requireAuth, (req, res) => {
    const a = accounts.getAccount(pInt(req.params.id));
    if (!a) {
      res.status(404).json({ ok: false, error: 'Account not found' });
      return;
    }
    res.json(a);
  });

  const handleCreateAccount = (req: AuthedRequest, res: Response) => {
    const { name, username, igUserId, instagram_account_id, accessToken, access_token, expiresAt, timezone } =
      req.body || {};
    const token = accessToken || access_token;
    const igId = igUserId || instagram_account_id;
    if (!name || !username || !igId || !token) {
      res.status(400).json({ ok: false, error: 'name, username, igUserId, and accessToken required' });
      return;
    }
    const account = accounts.createManualAccount({
      name,
      username,
      igUserId: igId,
      accessToken: token,
      expiresAt,
      timezone,
    });
    writeAuditLog(db, {
      userId: req.user?.id,
      accountId: account.id,
      action: 'account.create_manual',
      resourceType: 'instagram_account',
      resourceId: String(account.id),
    });
    res.json({ ok: true, account });
  };
  app.post('/api/accounts', requireAuth, handleCreateAccount);
  app.post('/api/profiles', requireAuth, handleCreateAccount);

  app.put('/api/accounts/:id', requireAuth, (req: AuthedRequest, res) => {
    const id = pInt(req.params.id);
    const updated = accounts.updateAccount(id, {
      name: req.body?.name,
      timezone: req.body?.timezone,
      dailyPublishLimit: req.body?.dailyPublishLimit,
      accessToken: req.body?.accessToken || req.body?.access_token,
      expiresAt: req.body?.expiresAt,
    });
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Account not found' });
      return;
    }
    res.json({ ok: true, account: updated });
  });

  app.post('/api/accounts/:id/test', requireAuth, async (req, res) => {
    const out = await accounts.testConnection(pInt(req.params.id));
    res.json(out);
  });
  app.post('/api/profiles/:id/test-token', requireAuth, async (req, res) => {
    const out = await accounts.testConnection(pInt(req.params.id));
    res.json(out);
  });

  app.post('/api/accounts/:id/refresh-token', requireAuth, async (req, res) => {
    const id = pInt(req.params.id);
    const ok = await accounts.refreshTokenForAccount(id);
    res.json({ ok, account: accounts.getAccount(id) });
  });

  app.post('/api/accounts/:id/pause', requireAuth, (req, res) => {
    const id = pInt(req.params.id);
    const updated = accounts.pauseAccountActivity(id, {
      publishing: req.body?.publishing,
      automations: req.body?.automations,
    });
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Account not found' });
      return;
    }
    res.json({ ok: true, account: updated });
  });

  app.post('/api/accounts/:id/disconnect', requireAuth, (req, res) => {
    const updated = accounts.disconnectAccount(pInt(req.params.id));
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Account not found' });
      return;
    }
    res.json({ ok: true, account: updated });
  });

  app.post('/api/accounts/:id/enable', requireAuth, (req, res) => {
    const updated = accounts.setActiveState(pInt(req.params.id), true);
    res.json({ ok: true, account: updated });
  });

  app.delete('/api/accounts/:id', requireAuth, (req, res) => {
    const id = pInt(req.params.id);
    if (req.query.permanent === 'true') {
      if (req.query.confirm !== 'DELETE') {
        res.status(400).json({ ok: false, error: 'Permanent deletion requires ?confirm=DELETE' });
        return;
      }
      const ok = accounts.removeAccount(id);
      res.json({ ok });
      return;
    }
    const updated = accounts.setActiveState(id, false);
    res.json({ ok: true, account: updated });
  });

  // Fetch recent external IG media for targeting in automations
  app.get('/api/accounts/:id/ig-media', requireAuth, async (req, res) => {
    const id = pInt(req.params.id);
    const acct = accounts.getRawAccount(id);
    const token = accounts.getDecryptedToken(id);
    if (!acct || !token) {
      res.json({ ok: true, items: [] });
      return;
    }
    const items = await getInstagramClient().listRecentMedia(acct.ig_user_id, token, 25);
    res.json({ ok: true, items });
  });

  // ── Media & Folders Routes ──────────────────────────────────────────────────
  app.get('/api/folders', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    res.json(media.listFolders(req.accountId!));
  });

  app.post('/api/folders', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const { id, name, color, parentId, productId, defaultAutomationId } = req.body || {};
    if (!name || String(name).length > 80) {
      res.status(400).json({ ok: false, error: 'Folder name required (max 80 chars)' });
      return;
    }
    try {
      const folder = media.upsertFolder({
        id,
        accountId: req.accountId!,
        parentId,
        name,
        color,
        productId,
        defaultAutomationId,
      });
      res.json({ ok: true, folder, id: folder.id });
    } catch (err) {
      res.status((err as { status?: number }).status || 400).json({
        ok: false,
        error: (err as Error).message,
      });
    }
  });

  app.delete('/api/folders/:id', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    try {
      const out = media.deleteFolder(req.accountId!, pStr(req.params.id));
      res.json(out);
    } catch (err) {
      res.status((err as { status?: number }).status || 500).json({
        ok: false,
        error: (err as Error).message,
      });
    }
  });

  app.get('/api/media', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const out = media.listAssets(req.accountId!, {
      filter: typeof req.query.filter === 'string' ? req.query.filter : undefined,
      folderId: typeof req.query.folderId === 'string' ? req.query.folderId : undefined,
      productId: req.query.productId ? parseInt(String(req.query.productId), 10) : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      sort: typeof req.query.sort === 'string' ? req.query.sort : undefined,
      page: req.query.page ? parseInt(String(req.query.page), 10) : 1,
      pageSize: req.query.pageSize ? parseInt(String(req.query.pageSize), 10) : 48,
    });
    res.json(out);
  });

  app.get('/api/folders/:id/videos', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const out = media.listAssets(req.accountId!, { folderId: pStr(req.params.id), pageSize: 200 });
    res.json(out.items);
  });

  app.post('/api/media/upload', requireAuth, requireAccount, upload.single('video'), async (req: AuthedRequest, res) => {
    if (!req.file) {
      res.status(400).json({ ok: false, error: 'No video file provided' });
      return;
    }
    const folderId =
      typeof req.body?.folderId === 'string' && req.body.folderId ? req.body.folderId : null;
    const productId = req.body?.productId ? parseInt(String(req.body.productId), 10) : null;
    const allowDuplicate = req.body?.allowDuplicate === 'true';

    try {
      const contentHash = computeFileSha256(req.file.path);
      if (!allowDuplicate) {
        const dup = media.findDuplicate(req.accountId!, contentHash, req.file.originalname, req.file.size);
        if (dup) {
          try { fs.unlinkSync(req.file.path); } catch { /* ignore */ }
          res.status(409).json({
            ok: false,
            duplicate: true,
            existingAsset: dup,
            error: `Duplicate video detected ("${dup.name}")`,
          });
          return;
        }
      }

      const uploaded = await getCloudinaryClient().uploadVideo(
        req.file.path,
        req.file.originalname
      );
      try { fs.unlinkSync(req.file.path); } catch { /* ignore */ }

      const asset = media.createAsset({
        accountId: req.accountId!,
        folderId,
        productId,
        name: req.file.originalname,
        cloudinaryUrl: uploaded.secureUrl,
        cloudinaryPublicId: uploaded.publicId,
        thumbnailUrl: uploaded.thumbnailUrl || null,
        fileSize: uploaded.bytes || req.file.size,
        durationSec: uploaded.duration || null,
        width: uploaded.width || null,
        height: uploaded.height || null,
        contentHash,
      });

      res.json({ ok: true, asset, url: uploaded.secureUrl, publicId: uploaded.publicId });
    } catch (err) {
      try { fs.unlinkSync(req.file.path); } catch { /* ignore */ }
      res.status(500).json({ ok: false, error: (err as Error).message });
    }
  });

  // Register external/pre-uploaded asset URL directly (helpful for bulk imports & tests)
  app.post('/api/media/register', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const { name, cloudinaryUrl, folderId, productId, fileSize, durationSec, contentHash } =
      req.body || {};
    if (!name || !cloudinaryUrl) {
      res.status(400).json({ ok: false, error: 'name and cloudinaryUrl required' });
      return;
    }
    const asset = media.createAsset({
      accountId: req.accountId!,
      folderId: folderId ?? null,
      productId: productId ?? null,
      name,
      cloudinaryUrl,
      fileSize,
      durationSec,
      contentHash,
    });
    res.json({ ok: true, asset });
  });

  app.post('/api/folders/:folderId/upload', requireAuth, requireAccount, upload.single('video'), async (req: AuthedRequest, res) => {
    const folderId = pStr(req.params.folderId);
    req.body = { ...(req.body || {}), folderId };
    if (!req.file) {
      res.status(400).json({ ok: false, error: 'No video file provided' });
      return;
    }
    try {
      const contentHash = computeFileSha256(req.file.path);
      const uploaded = await getCloudinaryClient().uploadVideo(req.file.path, req.file.originalname);
      try { fs.unlinkSync(req.file.path); } catch { /* ignore */ }
      const asset = media.createAsset({
        accountId: req.accountId!,
        folderId,
        name: req.file.originalname,
        cloudinaryUrl: uploaded.secureUrl,
        cloudinaryPublicId: uploaded.publicId,
        thumbnailUrl: uploaded.thumbnailUrl || null,
        fileSize: uploaded.bytes || req.file.size,
        durationSec: uploaded.duration || null,
        width: uploaded.width || null,
        height: uploaded.height || null,
        contentHash,
      });
      res.json({ ok: true, video: asset, asset });
    } catch (err) {
      try { fs.unlinkSync(req.file.path); } catch { /* ignore */ }
      res.status(500).json({ ok: false, error: (err as Error).message });
    }
  });

  app.patch('/api/media/:id', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const updated = media.updateAsset(req.accountId!, pStr(req.params.id), req.body || {});
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Asset not found' });
      return;
    }
    res.json({ ok: true, asset: updated });
  });

  app.post('/api/media/bulk-move', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const { assetIds, folderId } = req.body || {};
    const moved = media.bulkMove(req.accountId!, Array.isArray(assetIds) ? assetIds : [], folderId ?? null);
    res.json({ ok: true, moved });
  });

  app.post('/api/media/bulk-delete', requireAuth, requireAccount, async (req: AuthedRequest, res) => {
    const { assetIds, deleteFromCloudinary, force } = req.body || {};
    const out = await media.deleteAssets(
      req.accountId!,
      Array.isArray(assetIds) ? assetIds : [],
      { deleteFromCloudinary: Boolean(deleteFromCloudinary), force: Boolean(force) }
    );
    res.json({ ok: true, ...out });
  });

  // ── Captions Routes ─────────────────────────────────────────────────────────
  app.get('/api/caption-pools', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    res.json(captions.listPools(req.accountId!));
  });

  app.post('/api/caption-pools', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const { name, folderName, productId, automationId, rotationMode } = req.body || {};
    if (!name) {
      res.status(400).json({ ok: false, error: 'Pool name required' });
      return;
    }
    const pool = captions.createPool({
      accountId: req.accountId!,
      name,
      folderName,
      productId,
      automationId,
      rotationMode,
    });
    res.json({ ok: true, pool });
  });

  app.delete('/api/caption-pools/:id', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const ok = captions.deletePool(req.accountId!, pInt(req.params.id));
    res.json({ ok });
  });

  app.get('/api/captions', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const poolId = req.query.poolId ? parseInt(String(req.query.poolId), 10) : undefined;
    res.json(captions.listCaptions(req.accountId!, poolId));
  });

  app.post('/api/caption-pools/:id/import', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    try {
      const out = captions.importBulkToPool(
        req.accountId!,
        pInt(req.params.id),
        String(req.body?.rawText || ''),
        String(req.body?.hashtags || '')
      );
      res.json({ ok: true, ...out });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  });

  app.patch('/api/captions/:id', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const ok = captions.updateCaption(req.accountId!, pInt(req.params.id), req.body || {});
    res.json({ ok });
  });

  app.delete('/api/captions/:id', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const ok = captions.deleteCaption(req.accountId!, pInt(req.params.id));
    res.json({ ok });
  });

  // Legacy v2 caption pool routes
  app.get('/api/caption-pool', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const row = db
      .prepare('SELECT value FROM application_settings WHERE key = ?')
      .get(`caption_pool_${req.accountId!}`) as { value: string } | undefined;
    res.json({ pool: row?.value || '' });
  });

  app.post('/api/caption-pool', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    db.prepare('INSERT OR REPLACE INTO application_settings (key, value) VALUES (?, ?)').run(
      `caption_pool_${req.accountId!}`,
      String(req.body?.pool || '')
    );
    res.json({ ok: true });
  });

  // ── Queue, Scheduling & Publishing Routes ───────────────────────────────────
  app.get('/api/queue', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const items = scheduling.listQueue(req.accountId!, {
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
    });
    res.json(items);
  });

  app.get('/api/queue/stats', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    res.json(scheduling.getQueueStats(req.accountId!));
  });

  app.post('/api/queue', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const b = req.body || {};
    if (!b.name) {
      res.status(400).json({ ok: false, error: 'name is required' });
      return;
    }
    const item = scheduling.upsertSinglePost({
      id: b.id,
      accountId: req.accountId!,
      mediaId: b.mediaId || b.media_id,
      automationId: b.automationId ?? b.automation_id,
      productId: b.productId ?? b.product_id,
      name: b.name,
      fileSize: b.size || b.fileSize,
      cloudinaryUrl: b.cloudinaryUrl || b.cloudinary_url,
      caption: b.caption,
      hashtags: b.hashtags,
      date: b.date || b.scheduled_date,
      time: b.time || b.scheduled_time,
      timezone: b.timezone || req.account?.timezone || config.defaultTimezone,
      postType: b.type || b.postType || 'reel',
      status: b.status,
    });
    res.json({ ok: true, item });
  });

  app.post('/api/queue/reschedule', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const { postIds, startDate, startTime, intervalMins, timezone } = req.body || {};
    if (!Array.isArray(postIds) || !startDate || !startTime) {
      res.status(400).json({ ok: false, error: 'postIds, startDate, and startTime are required' });
      return;
    }
    const updated = scheduling.reschedulePosts(
      req.accountId!,
      postIds,
      startDate,
      startTime,
      Number(intervalMins || 2),
      timezone || req.account?.timezone || config.defaultTimezone
    );
    res.json({ ok: true, updated });
  });

  app.delete('/api/queue/:id', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const item = db
      .prepare('SELECT id, account_id, status FROM scheduled_posts WHERE id = ?')
      .get(pStr(req.params.id)) as { id: string; account_id: number; status: string } | undefined;
    if (!item) {
      res.status(404).json({ ok: false, error: 'Not found' });
      return;
    }
    if (item.account_id !== req.accountId) {
      res.status(403).json({ ok: false, error: 'Forbidden' });
      return;
    }
    if (item.status === 'publishing') {
      res.status(409).json({ ok: false, error: 'Cannot delete while publishing' });
      return;
    }
    db.prepare('DELETE FROM scheduled_posts WHERE id = ?').run(item.id);
    res.json({ ok: true });
  });

  app.post('/api/post/:id', requireAuth, async (req, res) => {
    const out = await publishing.triggerManualPublish(pStr(req.params.id));
    res.status(out.ok ? 200 : 400).json(out);
  });

  app.post('/api/smart-schedule/preview', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const plan = scheduling.planSmartSchedule({
      ...(req.body || {}),
      accountId: req.accountId!,
    });
    res.json(plan);
  });

  app.post('/api/smart-schedule', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    if (req.body?.captions) {
      db.prepare('INSERT OR REPLACE INTO application_settings (key, value) VALUES (?, ?)').run(
        `caption_pool_${req.accountId!}`,
        String(req.body.captions)
      );
    }
    const result = scheduling.commitSmartSchedule({
      ...(req.body || {}),
      accountId: req.accountId!,
    });
    res.status(result.ok ? 200 : 400).json({
      ...result,
      created: result.summary.plannedCount,
    });
  });

  app.get('/api/schedule-batches', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    res.json(scheduling.listBatches(req.accountId!));
  });

  app.post('/api/schedule-batches/:id/pause', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const paused = Boolean(req.body?.paused);
    const affected = scheduling.pauseBatch(req.accountId!, pStr(req.params.id), paused);
    res.json({ ok: true, affected });
  });

  app.delete('/api/schedule-batches/:id', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const out = scheduling.undoBatch(req.accountId!, pStr(req.params.id));
    res.json({ ok: true, ...out });
  });

  app.get('/api/schedule-templates', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    res.json(scheduling.listTemplates(req.accountId!));
  });

  app.post('/api/schedule-templates', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const tpl = scheduling.saveTemplate({
      accountId: req.accountId!,
      name: String(req.body?.name || 'Template'),
      timezone: String(req.body?.timezone || req.account?.timezone || 'Asia/Kolkata'),
      config: (req.body?.config || {}) as Record<string, unknown>,
    });
    res.json({ ok: true, template: tpl });
  });

  // ── Automations & Flow Builder Routes ───────────────────────────────────────
  app.get('/api/automations', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    res.json(automation.listAutomations(req.accountId!));
  });

  app.get('/api/automations/:id', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const item = automation.getAutomation(req.accountId!, pInt(req.params.id));
    if (!item) {
      res.status(404).json({ ok: false, error: 'Automation not found' });
      return;
    }
    res.json(item);
  });

  app.post('/api/automations/quick-wizard', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const wizardInput = { ...(req.body || {}), accountId: req.accountId! };
    const graph = compileQuickWizardToGraph(wizardInput);
    const saved = automation.saveDraft({
      id: wizardInput.id,
      accountId: req.accountId!,
      productId: wizardInput.productId ?? null,
      name: wizardInput.name || 'Comment to DM Automation',
      description: wizardInput.description || '',
      triggerType: 'comment',
      priority: wizardInput.priority ?? 100,
      graph,
    });
    if (wizardInput.activateImmediately) {
      const pub = automation.publishAutomation(req.accountId!, Number(saved.id));
      res.status(pub.ok ? 200 : 400).json(pub);
      return;
    }
    res.json({ ok: true, automation: saved });
  });

  app.post('/api/automations', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const saved = automation.saveDraft({
      id: req.body?.id,
      accountId: req.accountId!,
      productId: req.body?.productId ?? null,
      name: req.body?.name || 'Untitled Automation',
      description: req.body?.description || '',
      triggerType: req.body?.triggerType || 'comment',
      priority: req.body?.priority,
      graph: req.body?.graph || { nodes: [], edges: [] },
    });
    res.json({ ok: true, automation: saved });
  });

  app.post('/api/automations/:id/publish', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const out = automation.publishAutomation(req.accountId!, pInt(req.params.id));
    res.status(out.ok ? 200 : 400).json(out);
  });

  app.post('/api/automations/:id/status', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const ok = automation.setStatus(
      req.accountId!,
      pInt(req.params.id),
      req.body?.status || 'paused'
    );
    res.json({ ok });
  });

  app.post('/api/automations/:id/duplicate', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const copy = automation.duplicateAutomation(req.accountId!, pInt(req.params.id));
    res.json({ ok: Boolean(copy), automation: copy });
  });

  app.get('/api/automations/:id/export', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const data = automation.exportAutomationJson(req.accountId!, pInt(req.params.id));
    if (!data) {
      res.status(404).json({ ok: false, error: 'Not found' });
      return;
    }
    res.json(data);
  });

  app.post('/api/automations/validate', requireAuth, (req, res) => {
    res.json(validateFlowGraph(req.body?.graph));
  });

  app.post('/api/automations/simulate', requireAuth, (req, res) => {
    const out = automation.simulateFlow(req.body?.graph, req.body?.event || { text: '' });
    res.json(out);
  });

  // ── Inbox & Contacts CRM Routes ─────────────────────────────────────────────
  app.get('/api/inbox/conversations', requireAuth, (req: AuthedRequest, res) => {
    const rawAcc = req.headers['x-account-id'] || req.query.accountId;
    const accountId =
      rawAcc === 'all' || !rawAcc ? 'all' : parseInt(String(rawAcc), 10);
    res.json(
      inbox.listConversations(accountId, {
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        unreadOnly: req.query.unreadOnly === 'true',
      })
    );
  });

  app.get('/api/inbox/conversations/:id', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const detail = inbox.getConversationDetail(req.accountId!, pInt(req.params.id));
    if (!detail) {
      res.status(404).json({ ok: false, error: 'Conversation not found' });
      return;
    }
    res.json(detail);
  });

  app.post('/api/inbox/conversations/:id/reply', requireAuth, requireAccount, async (req: AuthedRequest, res) => {
    const text = String(req.body?.text || '').trim();
    if (!text) {
      res.status(400).json({ ok: false, error: 'Message text required' });
      return;
    }
    const out = await inbox.sendHumanReply(req.accountId!, pInt(req.params.id), text);
    res.status(out.ok ? 200 : 400).json(out);
  });

  app.patch('/api/inbox/conversations/:id', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const ok = inbox.updateConversation(req.accountId!, pInt(req.params.id), req.body || {});
    res.json({ ok });
  });

  app.get('/api/message-templates', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    res.json(inbox.listTemplates(req.accountId!));
  });

  app.post('/api/message-templates', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const tpl = inbox.saveTemplate({
      accountId: req.accountId!,
      name: String(req.body?.name || 'Saved Response'),
      category: req.body?.category,
      body: String(req.body?.body || ''),
      quickReplies: req.body?.quickReplies,
      buttons: req.body?.buttons,
    });
    res.json({ ok: true, template: tpl });
  });

  app.delete('/api/message-templates/:id', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    res.json({ ok: inbox.deleteTemplate(req.accountId!, pInt(req.params.id)) });
  });

  app.get('/api/contacts', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    res.json(
      contacts.listContacts(req.accountId!, {
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        tag: typeof req.query.tag === 'string' ? req.query.tag : undefined,
        segment: typeof req.query.segment === 'string' ? req.query.segment : undefined,
        page: req.query.page ? parseInt(String(req.query.page), 10) : 1,
        pageSize: req.query.pageSize ? parseInt(String(req.query.pageSize), 10) : 50,
      })
    );
  });

  app.get('/api/contacts/export.csv', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const csv = contacts.exportCsv(req.accountId!);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="postqueue-contacts.csv"');
    res.send(csv);
  });

  app.get('/api/contacts/:id', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const c = contacts.getContactDetail(req.accountId!, pInt(req.params.id));
    if (!c) {
      res.status(404).json({ ok: false, error: 'Contact not found' });
      return;
    }
    res.json(c);
  });

  app.post('/api/contacts/:id/tags', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    contacts.addTag(req.accountId!, pInt(req.params.id), String(req.body?.tag || ''));
    res.json({ ok: true });
  });

  app.delete('/api/contacts/:id/tags/:tag', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    contacts.removeTag(req.accountId!, pInt(req.params.id), pStr(req.params.tag));
    res.json({ ok: true });
  });

  app.patch('/api/contacts/:id', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    const id = pInt(req.params.id);
    if (req.body?.notes !== undefined) {
      contacts.updateNotes(req.accountId!, id, String(req.body.notes));
    }
    if (req.body?.optedOut !== undefined) {
      contacts.recordOptOut(req.accountId!, id, Boolean(req.body.optedOut), 'admin_manual');
    }
    res.json({ ok: true, contact: contacts.getContactDetail(req.accountId!, id) });
  });

  app.delete('/api/contacts/:id', requireAuth, requireAccount, (req: AuthedRequest, res) => {
    res.json({ ok: contacts.deleteContact(req.accountId!, pInt(req.params.id)) });
  });

  // ── Products & Links Routes ─────────────────────────────────────────────────
  app.get('/api/products', requireAuth, (req: AuthedRequest, res) => {
    const accId = req.headers['x-account-id']
      ? parseInt(String(req.headers['x-account-id']), 10)
      : null;
    res.json(products.listProducts(accId));
  });

  app.post('/api/products', requireAuth, (req, res) => {
    try {
      const prod = products.createProduct(req.body || {});
      res.json({ ok: true, product: prod });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  });

  app.put('/api/products/:id', requireAuth, (req, res) => {
    try {
      const prod = products.updateProduct(pInt(req.params.id), req.body || {});
      res.json({ ok: Boolean(prod), product: prod });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  });

  app.delete('/api/products/:id', requireAuth, (req, res) => {
    res.json({ ok: products.deleteProduct(pInt(req.params.id)) });
  });

  app.get('/api/links', requireAuth, (req: AuthedRequest, res) => {
    const accId = req.headers['x-account-id']
      ? parseInt(String(req.headers['x-account-id']), 10)
      : null;
    res.json(products.listLinks(accId));
  });

  app.post('/api/links', requireAuth, (req, res) => {
    try {
      const link = products.createLink(req.body || {});
      res.json({ ok: true, link });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  });

  app.put('/api/links/:id', requireAuth, (req, res) => {
    try {
      const link = products.updateLink(pInt(req.params.id), req.body || {});
      res.json({ ok: Boolean(link), link });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  });

  app.delete('/api/links/:id', requireAuth, (req, res) => {
    res.json({ ok: products.deleteLink(pInt(req.params.id)) });
  });

  // ── Analytics, Shopify, Webhooks Admin, Logs, Notifications, Search ─────────
  app.get('/api/analytics', requireAuth, (req: AuthedRequest, res) => {
    const rawAcc = req.headers['x-account-id'] || req.query.accountId;
    const accountId = rawAcc === 'all' || !rawAcc ? 'all' : parseInt(String(rawAcc), 10);
    res.json(
      analytics.getOverview(accountId, {
        startDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
        endDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
        days: req.query.days ? parseInt(String(req.query.days), 10) : 30,
      })
    );
  });

  app.post('/api/analytics/sync-insights', requireAuth, requireAccount, async (req: AuthedRequest, res) => {
    const out = await analytics.syncInsightsForAccount(req.accountId!);
    res.json({ ok: true, ...out });
  });

  app.get('/api/shopify/status', requireAuth, (_req, res) => {
    res.json(shopify.getStatus());
  });

  app.post('/api/shopify/sync-products', requireAuth, async (_req, res) => {
    const out = await shopify.syncProducts();
    res.status(out.ok ? 200 : 400).json(out);
  });

  app.get('/api/webhook-events', requireAuth, (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    res.json(webhooks.listEvents(100, status));
  });

  app.post('/api/webhook-events/:id/replay', requireAuth, async (req, res) => {
    const ok = await webhooks.replayEvent(pInt(req.params.id));
    res.json({ ok });
  });

  app.get('/api/notifications', requireAuth, (req, res) => {
    res.json({
      items: notifications.list(50, req.query.unreadOnly === 'true'),
      unreadCount: notifications.unreadCount(),
    });
  });

  app.post('/api/notifications/:id/read', requireAuth, (req, res) => {
    notifications.markRead(pInt(req.params.id));
    res.json({ ok: true });
  });

  app.post('/api/notifications/read-all', requireAuth, (_req, res) => {
    notifications.markAllRead();
    res.json({ ok: true });
  });

  app.get('/api/logs', requireAuth, (req: AuthedRequest, res) => {
    const rawAcc = req.headers['x-account-id'] || req.query.accountId;
    const limit = Math.min(parseInt(String(req.query.limit || '200'), 10), 1000);
    if (rawAcc && rawAcc !== 'all') {
      res.json(
        db
          .prepare(
            'SELECT * FROM activity_logs WHERE account_id = ? ORDER BY created_at DESC, id DESC LIMIT ?'
          )
          .all(parseInt(String(rawAcc), 10), limit)
      );
    } else {
      res.json(
        db
          .prepare('SELECT * FROM activity_logs ORDER BY created_at DESC, id DESC LIMIT ?')
          .all(limit)
      );
    }
  });

  app.get('/api/search', requireAuth, (req, res) => {
    const q = String(req.query.q || '').trim();
    if (!q) {
      res.json({ accounts: [], videos: [], automations: [], contacts: [], posts: [], products: [] });
      return;
    }
    const like = `%${q}%`;
    res.json({
      accounts: db
        .prepare('SELECT id, name, username FROM instagram_accounts WHERE name LIKE ? OR username LIKE ? LIMIT 5')
        .all(like, like),
      videos: db
        .prepare('SELECT id, name, account_id FROM media_assets WHERE name LIKE ? LIMIT 5')
        .all(like),
      automations: db
        .prepare('SELECT id, name, status, account_id FROM automations WHERE name LIKE ? LIMIT 5')
        .all(like),
      contacts: db
        .prepare('SELECT id, username, display_name, account_id FROM contacts WHERE username LIKE ? OR display_name LIKE ? LIMIT 5')
        .all(like, like),
      posts: db
        .prepare('SELECT id, name, status, scheduled_date, account_id FROM scheduled_posts WHERE name LIKE ? OR caption LIKE ? LIMIT 5')
        .all(like, like),
      products: db
        .prepare('SELECT id, name, price, currency FROM products WHERE name LIKE ? LIMIT 5')
        .all(like),
    });
  });

  // Static client bundle in production
  if (fs.existsSync(publicDir)) {
    app.use(express.static(publicDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/r/')) {
        next();
        return;
      }
      res.sendFile(path.join(publicDir, 'index.html'));
    });
  }

  return { app, services };
}
