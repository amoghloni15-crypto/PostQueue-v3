import { SqliteDatabase } from '../../db/sqliteCompat';
import crypto from 'crypto';
import { config } from '../../config/env';
import {
  decryptSecret,
  encryptSecret,
  generatePkcePair,
  generateRandomState,
} from '../../utils/crypto';
import { getInstagramClient } from '../../integrations/instagramClient';
import { logger } from '../../utils/logger';
import { NotificationService } from '../notifications/notificationService';

export const INSTAGRAM_LOGIN_SCOPES = [
  'instagram_business_basic',
  'instagram_business_content_publish',
  'instagram_business_manage_comments',
  'instagram_business_manage_messages',
  'instagram_business_manage_insights',
];

export const DEFAULT_WEBHOOK_FIELDS = [
  'comments',
  'live_comments',
  'messages',
  'messaging_postbacks',
  'message_reactions',
];

interface AccountDbRow {
  id: number;
  workspace_id: number;
  name: string;
  username: string;
  ig_user_id: string;
  ig_graph_id: string | null;
  account_type: string;
  avatar_url: string | null;
  timezone: string;
  connection_status: string;
  publishing_paused: number;
  automations_paused: number;
  is_active: number;
  daily_publish_limit: number;
  webhook_subscribed: number;
  webhook_fields_json: string;
  last_synced_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

interface CredDbRow {
  id: number;
  account_id: number;
  access_token_enc: string;
  token_iv: string;
  token_tag: string;
  token_type: string;
  auth_method: string;
  token_created_at: string;
  expires_at: string | null;
  last_refreshed_at: string | null;
  refresh_attempts: number;
  last_refresh_error: string | null;
}

export interface SafeAccountView {
  id: number;
  workspaceId: number;
  name: string;
  username: string;
  igUserId: string;
  igGraphId: string | null;
  accountType: string;
  avatarUrl: string | null;
  timezone: string;
  connectionStatus: string;
  publishingPaused: boolean;
  automationsPaused: boolean;
  isActive: boolean;
  dailyPublishLimit: number;
  webhookSubscribed: boolean;
  webhookFields: string[];
  lastSyncedAt: string | null;
  lastError: string | null;
  hasToken: boolean;
  tokenCreatedAt: string | null;
  tokenExpiresAt: string | null;
  lastRefreshedAt: string | null;
  daysUntilExpiry: number | null;
  needsReconnect: boolean;
  scheduledCount: number;
  permissions: Array<{ scope: string; granted: boolean }>;
  createdAt: string;
  updatedAt: string;
}

export class AccountService {
  private readonly refreshLocks = new Map<number, Promise<boolean>>();

  constructor(
    private readonly db: SqliteDatabase,
    private readonly notifications: NotificationService,
    private readonly encryptionKey = config.tokenEncryptionKey
  ) {}

  listAccounts(includeInactive = true): SafeAccountView[] {
    const sql = includeInactive
      ? 'SELECT * FROM instagram_accounts ORDER BY id ASC'
      : 'SELECT * FROM instagram_accounts WHERE is_active = 1 ORDER BY id ASC';
    const rows = this.db.prepare(sql).all() as AccountDbRow[];
    return rows.map((r) => this.toSafeView(r));
  }

  getAccount(accountId: number): SafeAccountView | null {
    const row = this.db
      .prepare('SELECT * FROM instagram_accounts WHERE id = ?')
      .get(accountId) as AccountDbRow | undefined;
    return row ? this.toSafeView(row) : null;
  }

  getRawAccount(accountId: number): AccountDbRow | null {
    return (
      (this.db
        .prepare('SELECT * FROM instagram_accounts WHERE id = ?')
        .get(accountId) as AccountDbRow | undefined) || null
    );
  }

  findByIgUserId(igUserId: string): AccountDbRow | null {
    return (
      (this.db
        .prepare(
          'SELECT * FROM instagram_accounts WHERE ig_user_id = ? OR ig_graph_id = ? LIMIT 1'
        )
        .get(igUserId, igUserId) as AccountDbRow | undefined) || null
    );
  }

  getDecryptedToken(accountId: number): string | null {
    const cred = this.db
      .prepare('SELECT * FROM account_credentials WHERE account_id = ?')
      .get(accountId) as CredDbRow | undefined;
    if (!cred) return null;
    try {
      const plain = decryptSecret(
        cred.access_token_enc,
        cred.token_iv,
        cred.token_tag,
        this.encryptionKey
      );
      if (!plain || plain.startsWith('__placeholder')) return null;
      return plain;
    } catch (err) {
      logger.error(
        `Token decryption failed for account ${accountId}: ${(err as Error).message}`,
        null,
        null,
        accountId
      );
      return null;
    }
  }

  toSafeView(row: AccountDbRow): SafeAccountView {
    const cred = this.db
      .prepare('SELECT * FROM account_credentials WHERE account_id = ?')
      .get(row.id) as CredDbRow | undefined;

    let hasToken = false;
    if (cred) {
      try {
        const plain = decryptSecret(
          cred.access_token_enc,
          cred.token_iv,
          cred.token_tag,
          this.encryptionKey
        );
        hasToken = Boolean(plain && !plain.startsWith('__placeholder'));
      } catch {
        hasToken = false;
      }
    }

    let daysUntilExpiry: number | null = null;
    if (cred?.expires_at) {
      daysUntilExpiry = Math.floor(
        (new Date(cred.expires_at).getTime() - Date.now()) / 86_400_000
      );
    }

    const schedRow = this.db
      .prepare(
        "SELECT COUNT(*) as n FROM scheduled_posts WHERE account_id = ? AND status = 'scheduled'"
      )
      .get(row.id) as { n: number };

    const perms = this.db
      .prepare('SELECT scope, granted FROM account_permissions WHERE account_id = ?')
      .all(row.id) as Array<{ scope: string; granted: number }>;

    let webhookFields: string[] = [];
    try {
      webhookFields = JSON.parse(row.webhook_fields_json || '[]') as string[];
    } catch {
      webhookFields = [];
    }

    const needsReconnect =
      ['needs_reconnect', 'expired', 'revoked', 'disconnected', 'placeholder'].includes(
        row.connection_status
      ) || !hasToken;

    return {
      id: row.id,
      workspaceId: row.workspace_id,
      name: row.name,
      username: row.username,
      igUserId: row.ig_user_id,
      igGraphId: row.ig_graph_id,
      accountType: row.account_type,
      avatarUrl: row.avatar_url,
      timezone: row.timezone,
      connectionStatus: row.connection_status,
      publishingPaused: Boolean(row.publishing_paused),
      automationsPaused: Boolean(row.automations_paused),
      isActive: Boolean(row.is_active),
      dailyPublishLimit: row.daily_publish_limit,
      webhookSubscribed: Boolean(row.webhook_subscribed),
      webhookFields,
      lastSyncedAt: row.last_synced_at,
      lastError: row.last_error,
      hasToken,
      tokenCreatedAt: cred?.token_created_at || null,
      tokenExpiresAt: cred?.expires_at || null,
      lastRefreshedAt: cred?.last_refreshed_at || null,
      daysUntilExpiry,
      needsReconnect,
      scheduledCount: schedRow.n,
      permissions: perms.map((p) => ({ scope: p.scope, granted: Boolean(p.granted) })),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /**
   * Step 1 of Instagram Login OAuth: creates single-use state + PKCE session.
   */
  startOAuthFlow(params: {
    workspaceId?: number;
    reconnectAccountId?: number | null;
    redirectUri?: string;
  }): { authorizeUrl: string; state: string; expiresAt: string } {
    const appId = process.env.INSTAGRAM_APP_ID || config.instagram.appId;
    if (!appId) {
      throw new Error(
        'INSTAGRAM_APP_ID is not configured. Complete the Meta Developer Setup before connecting via OAuth.'
      );
    }

    const state = generateRandomState(32);
    const { verifier, challenge } = generatePkcePair();
    const redirectUri =
      params.redirectUri ||
      process.env.INSTAGRAM_REDIRECT_URI ||
      config.instagram.redirectUri;
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const id = crypto.randomUUID();

    this.db
      .prepare(
        `INSERT INTO oauth_sessions
          (id, state, code_verifier, workspace_id, reconnect_account_id, redirect_uri, scopes, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        state,
        verifier,
        params.workspaceId || 1,
        params.reconnectAccountId ?? null,
        redirectUri,
        INSTAGRAM_LOGIN_SCOPES.join(','),
        expiresAt
      );

    const ig = getInstagramClient();
    const authorizeUrl = ig.buildAuthorizeUrl({
      clientId: appId,
      redirectUri,
      state,
      scopes: INSTAGRAM_LOGIN_SCOPES,
      codeChallenge: challenge,
    });

    return { authorizeUrl, state, expiresAt };
  }

  /**
   * Step 2 of Instagram Login OAuth: validates state, exchanges code -> short -> long token,
   * verifies professional account type, encrypts token, subscribes webhooks, and checks health.
   */
  async handleOAuthCallback(params: {
    code?: string;
    state?: string;
    error?: string;
    errorDescription?: string;
  }): Promise<{
    ok: boolean;
    account?: SafeAccountView;
    errorCode?: string;
    error?: string;
  }> {
    if (params.error) {
      return {
        ok: false,
        errorCode: 'USER_CANCELLED',
        error:
          params.errorDescription ||
          'Instagram authorization was cancelled or denied by the user.',
      };
    }

    if (!params.state || !params.code) {
      return {
        ok: false,
        errorCode: 'MISSING_PARAMS',
        error: 'Missing OAuth authorization code or state parameter.',
      };
    }

    // Atomically claim single-use state
    const session = this.db
      .prepare('SELECT * FROM oauth_sessions WHERE state = ?')
      .get(params.state) as
      | {
          id: string;
          state: string;
          code_verifier: string;
          workspace_id: number;
          reconnect_account_id: number | null;
          redirect_uri: string;
          scopes: string;
          expires_at: string;
          used_at: string | null;
        }
      | undefined;

    if (!session) {
      return {
        ok: false,
        errorCode: 'INVALID_STATE',
        error: 'Invalid OAuth state parameter. Please try connecting again.',
      };
    }

    if (session.used_at) {
      return {
        ok: false,
        errorCode: 'STATE_REUSED',
        error: 'This authorization link has already been used.',
      };
    }

    if (new Date(session.expires_at).getTime() <= Date.now()) {
      return {
        ok: false,
        errorCode: 'SESSION_EXPIRED',
        error: 'The authorization session expired (15 min limit). Please start again.',
      };
    }

    const claim = this.db
      .prepare(
        "UPDATE oauth_sessions SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL"
      )
      .run(session.id);

    if (claim.changes === 0) {
      return {
        ok: false,
        errorCode: 'STATE_REUSED',
        error: 'Concurrent OAuth callback detected.',
      };
    }

    const ig = getInstagramClient();
    let longToken: string;
    let expiresAt: string;
    let grantedPermissions: string[] = INSTAGRAM_LOGIN_SCOPES;

    try {
      const appId = process.env.INSTAGRAM_APP_ID || config.instagram.appId;
      const appSecret = process.env.INSTAGRAM_APP_SECRET || config.instagram.appSecret;
      const shortRes = await ig.exchangeCodeForShortLivedToken({
        clientId: appId,
        clientSecret: appSecret,
        redirectUri: session.redirect_uri,
        code: params.code,
        codeVerifier: session.code_verifier,
      });

      if (shortRes.permissions?.length) {
        grantedPermissions = shortRes.permissions;
      }

      const longRes = await ig.exchangeShortForLongLivedToken({
        clientSecret: appSecret,
        shortLivedToken: shortRes.accessToken,
      });

      longToken = longRes.accessToken;
      const ttlSeconds = longRes.expiresInSeconds || 5_184_000;
      expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
    } catch (err) {
      return {
        ok: false,
        errorCode: 'TOKEN_EXCHANGE_FAILED',
        error: `Failed to exchange Instagram authorization code: ${(err as Error).message}`,
      };
    }

    let profile;
    try {
      profile = await ig.getMe(longToken);
    } catch (err) {
      return {
        ok: false,
        errorCode: 'PROFILE_FETCH_FAILED',
        error: `Connected token could not load Instagram profile: ${(err as Error).message}`,
      };
    }

    // Reject personal accounts with clear guidance
    const acctType = (profile.accountType || 'BUSINESS').toUpperCase();
    if (acctType === 'PERSONAL') {
      return {
        ok: false,
        errorCode: 'PERSONAL_ACCOUNT_UNSUPPORTED',
        error:
          'Personal Instagram accounts are not supported by the official Instagram API. Switch @' +
          profile.username +
          ' to a Professional (Business or Creator) account in Instagram Settings and try again.',
      };
    }

    const encrypted = encryptSecret(longToken, this.encryptionKey);
    const cleanUsername = profile.username.replace(/^@/, '');

    // Identity verification on reconnect or duplicate account detection
    let targetAccountId = session.reconnect_account_id;
    const existingByIgId = this.findByIgUserId(profile.userId);

    if (targetAccountId) {
      const targetRow = this.getRawAccount(targetAccountId);
      if (
        targetRow &&
        targetRow.ig_user_id !== '__placeholder__' &&
        targetRow.ig_user_id !== profile.userId &&
        targetRow.ig_graph_id !== profile.userId
      ) {
        return {
          ok: false,
          errorCode: 'IDENTITY_MISMATCH',
          error: `Reconnection mismatch: you signed into @${cleanUsername}, which does not match @${targetRow.username}. Connect it as a new account or sign into @${targetRow.username}.`,
        };
      }
    } else if (existingByIgId) {
      // Safe reconnection for duplicate OAuth connect of an existing account
      targetAccountId = existingByIgId.id;
    }

    let savedAccountId: number;
    const tx = this.db.transaction(() => {
      if (targetAccountId) {
        this.db
          .prepare(
            `UPDATE instagram_accounts SET
              name = COALESCE(NULLIF(?, ''), name),
              username = ?,
              ig_user_id = ?,
              ig_graph_id = ?,
              account_type = ?,
              avatar_url = COALESCE(?, avatar_url),
              connection_status = 'connected',
              is_active = 1,
              publishing_paused = 0,
              last_synced_at = datetime('now'),
              last_error = NULL,
              updated_at = datetime('now')
             WHERE id = ?`
          )
          .run(
            profile.name || cleanUsername,
            cleanUsername,
            profile.userId,
            profile.id,
            acctType,
            profile.profilePictureUrl || null,
            targetAccountId
          );
        savedAccountId = targetAccountId;
      } else {
        const res = this.db
          .prepare(
            `INSERT INTO instagram_accounts
              (workspace_id, name, username, ig_user_id, ig_graph_id, account_type,
               avatar_url, timezone, connection_status, is_active, last_synced_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'connected', 1, datetime('now'))`
          )
          .run(
            session.workspace_id,
            profile.name || cleanUsername,
            cleanUsername,
            profile.userId,
            profile.id,
            acctType,
            profile.profilePictureUrl || null,
            config.defaultTimezone
          );
        savedAccountId = Number(res.lastInsertRowid);
      }

      this.db
        .prepare(
          `INSERT INTO account_credentials
            (account_id, access_token_enc, token_iv, token_tag, token_type, auth_method,
             token_created_at, expires_at, last_refreshed_at, refresh_attempts, last_refresh_error, updated_at)
           VALUES (?, ?, ?, ?, 'bearer', 'instagram_login', datetime('now'), ?, datetime('now'), 0, NULL, datetime('now'))
           ON CONFLICT(account_id) DO UPDATE SET
             access_token_enc = excluded.access_token_enc,
             token_iv = excluded.token_iv,
             token_tag = excluded.token_tag,
             token_created_at = datetime('now'),
             expires_at = excluded.expires_at,
             last_refreshed_at = datetime('now'),
             refresh_attempts = 0,
             last_refresh_error = NULL,
             updated_at = datetime('now')`
        )
        .run(savedAccountId, encrypted.enc, encrypted.iv, encrypted.tag, expiresAt);

      for (const scope of INSTAGRAM_LOGIN_SCOPES) {
        const granted = grantedPermissions.includes(scope) ? 1 : 0;
        this.db
          .prepare(
            `INSERT INTO account_permissions (account_id, scope, granted, checked_at)
             VALUES (?, ?, ?, datetime('now'))
             ON CONFLICT(account_id, scope) DO UPDATE SET granted = excluded.granted, checked_at = datetime('now')`
          )
          .run(savedAccountId, scope, granted);
      }
    });

    tx();

    // Subscribe webhooks outside transaction
    const subRes = await ig.subscribeWebhooks(
      profile.userId,
      longToken,
      DEFAULT_WEBHOOK_FIELDS
    );
    this.db
      .prepare(
        `UPDATE instagram_accounts
         SET webhook_subscribed = ?, webhook_fields_json = ?, last_error = COALESCE(?, last_error)
         WHERE id = ?`
      )
      .run(
        subRes.ok ? 1 : 0,
        JSON.stringify(subRes.subscribedFields),
        subRes.ok ? null : subRes.error || null,
        savedAccountId!
      );

    if (!subRes.ok) {
      await this.notifications.notify({
        accountId: savedAccountId!,
        category: 'webhook_failure',
        severity: 'warning',
        title: `Webhook subscription warning for @${cleanUsername}`,
        body: subRes.error || 'Could not subscribe webhook fields automatically.',
        groupKey: `webhook_sub_${savedAccountId!}`,
        actionUrl: '/accounts',
      });
    }

    // Resume eligible paused jobs after reconnect
    this.db
      .prepare(
        `UPDATE scheduled_posts SET status = 'scheduled', error = NULL
         WHERE account_id = ? AND status = 'paused' AND failure_type = 'auth'`
      )
      .run(savedAccountId!);

    logger.info(`Instagram account connected via OAuth: @${cleanUsername}`, null, null, savedAccountId!);

    return { ok: true, account: this.getAccount(savedAccountId!)! };
  }

  /**
   * Manual / legacy account create (preserved for migration & manual test credentials)
   */
  createManualAccount(input: {
    name: string;
    username: string;
    igUserId: string;
    accessToken: string;
    expiresAt?: string | null;
    timezone?: string;
  }): SafeAccountView {
    const cleanUsername = input.username.replace(/^@/, '').trim();
    const enc = encryptSecret(input.accessToken, this.encryptionKey);
    let newId = 0;

    const tx = this.db.transaction(() => {
      const res = this.db
        .prepare(
          `INSERT INTO instagram_accounts
            (workspace_id, name, username, ig_user_id, timezone, connection_status, is_active)
           VALUES (1, ?, ?, ?, ?, 'connected', 1)`
        )
        .run(
          input.name.trim(),
          cleanUsername,
          input.igUserId.trim(),
          input.timezone || config.defaultTimezone
        );
      newId = Number(res.lastInsertRowid);
      this.db
        .prepare(
          `INSERT INTO account_credentials
            (account_id, access_token_enc, token_iv, token_tag, auth_method, expires_at)
           VALUES (?, ?, ?, ?, 'manual', ?)`
        )
        .run(newId, enc.enc, enc.iv, enc.tag, input.expiresAt || null);
    });
    tx();
    return this.getAccount(newId)!;
  }

  updateAccount(
    accountId: number,
    patch: {
      name?: string;
      timezone?: string;
      dailyPublishLimit?: number;
      accessToken?: string;
      expiresAt?: string | null;
    }
  ): SafeAccountView | null {
    const existing = this.getRawAccount(accountId);
    if (!existing) return null;

    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE instagram_accounts SET
            name = COALESCE(?, name),
            timezone = COALESCE(?, timezone),
            daily_publish_limit = COALESCE(?, daily_publish_limit),
            updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(
          patch.name ?? null,
          patch.timezone ?? null,
          patch.dailyPublishLimit ?? null,
          accountId
        );

      if (patch.accessToken) {
        const enc = encryptSecret(patch.accessToken, this.encryptionKey);
        this.db
          .prepare(
            `INSERT INTO account_credentials
              (account_id, access_token_enc, token_iv, token_tag, expires_at, updated_at)
             VALUES (?, ?, ?, ?, ?, datetime('now'))
             ON CONFLICT(account_id) DO UPDATE SET
               access_token_enc = excluded.access_token_enc,
               token_iv = excluded.token_iv,
               token_tag = excluded.token_tag,
               expires_at = COALESCE(excluded.expires_at, account_credentials.expires_at),
               updated_at = datetime('now')`
          )
          .run(accountId, enc.enc, enc.iv, enc.tag, patch.expiresAt ?? null);

        this.db
          .prepare(
            "UPDATE instagram_accounts SET connection_status = 'connected', last_error = NULL WHERE id = ?"
          )
          .run(accountId);
      }
    });
    tx();
    return this.getAccount(accountId);
  }

  async testConnection(accountId: number): Promise<{
    ok: boolean;
    account?: SafeAccountView;
    profile?: Record<string, unknown>;
    error?: string;
  }> {
    const acct = this.getRawAccount(accountId);
    if (!acct) return { ok: false, error: 'Account not found' };

    const token = this.getDecryptedToken(accountId);
    if (!token) {
      this.markConnectionIssue(accountId, 'needs_reconnect', 'No valid access token configured');
      return { ok: false, error: 'No valid access token configured' };
    }

    const ig = getInstagramClient();
    try {
      const me = await ig.getMe(token);
      this.db
        .prepare(
          `UPDATE instagram_accounts
           SET username = COALESCE(NULLIF(?, ''), username),
               avatar_url = COALESCE(?, avatar_url),
               connection_status = 'connected',
               last_synced_at = datetime('now'),
               last_error = NULL,
               updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(me.username.replace(/^@/, ''), me.profilePictureUrl || null, accountId);
      return {
        ok: true,
        account: this.getAccount(accountId)!,
        profile: {
          id: me.userId,
          username: me.username,
          name: me.name,
          accountType: me.accountType,
          followersCount: me.followersCount,
        },
      };
    } catch (err) {
      const msg = (err as Error).message;
      const igErr = (err as { igError?: { code?: number } }).igError;
      const status = igErr?.code === 190 ? 'revoked' : 'needs_reconnect';
      this.markConnectionIssue(accountId, status, msg);
      return { ok: false, error: msg, account: this.getAccount(accountId)! };
    }
  }

  async refreshTokenForAccount(accountId: number): Promise<boolean> {
    const existingLock = this.refreshLocks.get(accountId);
    if (existingLock) return existingLock;

    const promise = this._doRefreshToken(accountId).finally(() => {
      this.refreshLocks.delete(accountId);
    });
    this.refreshLocks.set(accountId, promise);
    return promise;
  }

  private async _doRefreshToken(accountId: number): Promise<boolean> {
    const acct = this.getRawAccount(accountId);
    const token = this.getDecryptedToken(accountId);
    if (!acct || !token) return false;

    const ig = getInstagramClient();
    try {
      const refreshed = await ig.refreshLongLivedToken(token);
      const ttlSeconds = refreshed.expiresInSeconds || 5_184_000;
      const newExpiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
      const enc = encryptSecret(refreshed.accessToken, this.encryptionKey);

      const me = await ig.getMe(refreshed.accessToken);

      const tx = this.db.transaction(() => {
        this.db
          .prepare(
            `UPDATE account_credentials SET
              access_token_enc = ?,
              token_iv = ?,
              token_tag = ?,
              expires_at = ?,
              last_refreshed_at = datetime('now'),
              refresh_attempts = 0,
              last_refresh_error = NULL,
              updated_at = datetime('now')
             WHERE account_id = ?`
          )
          .run(enc.enc, enc.iv, enc.tag, newExpiresAt, accountId);

        this.db
          .prepare(
            `UPDATE instagram_accounts SET
              connection_status = 'connected',
              avatar_url = COALESCE(?, avatar_url),
              last_synced_at = datetime('now'),
              last_error = NULL,
              updated_at = datetime('now')
             WHERE id = ?`
          )
          .run(me.profilePictureUrl || null, accountId);
      });
      tx();

      logger.info(`Refreshed Instagram token for @${acct.username}`, null, null, accountId);
      return true;
    } catch (err) {
      const msg = (err as Error).message;
      const igErr = (err as { igError?: { code?: number } }).igError;
      const isRevokedOrExpired =
        igErr?.code === 190 ||
        /expired|revoked|invalid oauth|session has expired/i.test(msg);

      this.db
        .prepare(
          `UPDATE account_credentials SET
            refresh_attempts = refresh_attempts + 1,
            last_refresh_error = ?,
            updated_at = datetime('now')
           WHERE account_id = ?`
        )
        .run(msg, accountId);

      if (isRevokedOrExpired) {
        this.markConnectionIssue(accountId, 'revoked', msg);
        this.pauseAccountActivity(accountId, { publishing: true, automations: true });
        await this.notifications.notify({
          accountId,
          category: 'token_expiry',
          severity: 'error',
          title: `Reconnect Instagram required for @${acct.username}`,
          body: `Token renewal failed (${msg}). Publishing and automations have been safely paused until you reconnect.`,
          groupKey: `token_revoked_${accountId}`,
          actionUrl: '/accounts',
        });
      }
      return false;
    }
  }

  async refreshEligibleTokens(): Promise<{ checked: number; refreshed: number; failed: number }> {
    const rows = this.db
      .prepare(
        `SELECT a.id, a.username, c.token_created_at, c.expires_at
         FROM instagram_accounts a
         JOIN account_credentials c ON c.account_id = a.id
         WHERE a.is_active = 1 AND a.connection_status = 'connected'
           AND c.expires_at IS NOT NULL`
      )
      .all() as Array<{
      id: number;
      username: string;
      token_created_at: string;
      expires_at: string;
    }>;

    let refreshed = 0;
    let failed = 0;
    const now = Date.now();
    const fourteenDaysMs = 14 * 86_400_000;
    const twentyFourHoursMs = 24 * 3_600_000;

    for (const row of rows) {
      const expiresMs = new Date(row.expires_at).getTime();
      const createdMs = new Date(row.token_created_at).getTime();
      if (expiresMs <= now) {
        this.markConnectionIssue(row.id, 'expired', 'Access token has expired');
        failed++;
        continue;
      }
      if (expiresMs - now <= fourteenDaysMs && now - createdMs >= twentyFourHoursMs) {
        const ok = await this.refreshTokenForAccount(row.id);
        if (ok) refreshed++;
        else failed++;
      }
    }
    return { checked: rows.length, refreshed, failed };
  }

  markConnectionIssue(
    accountId: number,
    status: 'needs_reconnect' | 'expired' | 'revoked' | 'disconnected',
    reason: string
  ): void {
    this.db
      .prepare(
        `UPDATE instagram_accounts
         SET connection_status = ?, last_error = ?, updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(status, reason, accountId);
  }

  pauseAccountActivity(
    accountId: number,
    opts: { publishing?: boolean; automations?: boolean }
  ): SafeAccountView | null {
    const sets: string[] = [];
    if (opts.publishing !== undefined) {
      sets.push(`publishing_paused = ${opts.publishing ? 1 : 0}`);
    }
    if (opts.automations !== undefined) {
      sets.push(`automations_paused = ${opts.automations ? 1 : 0}`);
    }
    if (!sets.length) return this.getAccount(accountId);
    this.db
      .prepare(
        `UPDATE instagram_accounts SET ${sets.join(', ')}, updated_at = datetime('now') WHERE id = ?`
      )
      .run(accountId);
    return this.getAccount(accountId);
  }

  disconnectAccount(accountId: number): SafeAccountView | null {
    const tx = this.db.transaction(() => {
      const placeholder = encryptSecret('__placeholder_disconnected__', this.encryptionKey);
      this.db
        .prepare(
          `UPDATE account_credentials
           SET access_token_enc = ?, token_iv = ?, token_tag = ?, expires_at = NULL, updated_at = datetime('now')
           WHERE account_id = ?`
        )
        .run(placeholder.enc, placeholder.iv, placeholder.tag, accountId);

      this.db
        .prepare(
          `UPDATE instagram_accounts
           SET connection_status = 'disconnected', publishing_paused = 1, automations_paused = 1,
               webhook_subscribed = 0, updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(accountId);
    });
    tx();
    return this.getAccount(accountId);
  }

  setActiveState(accountId: number, active: boolean): SafeAccountView | null {
    this.db
      .prepare(
        `UPDATE instagram_accounts SET is_active = ?, updated_at = datetime('now') WHERE id = ?`
      )
      .run(active ? 1 : 0, accountId);
    return this.getAccount(accountId);
  }

  removeAccount(accountId: number): boolean {
    const res = this.db
      .prepare('DELETE FROM instagram_accounts WHERE id = ?')
      .run(accountId);
    return res.changes > 0;
  }
}
