import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { createTestEnv, TestEnv } from './helpers/testHarness';

describe('Meta Unified Login OAuth, Token Lifecycle & Account Isolation', () => {
  let env: TestEnv;

  beforeEach(async () => {
    env = await createTestEnv();
  });

  afterEach(() => {
    env.cleanup();
  });

  it('Generates valid Meta Unified Login authorization URL with config_id and Railway callback', () => {
    const { authorizeUrl, state } = env.services.accounts.startOAuthFlow({ workspaceId: 1 });
    const parsed = new URL(authorizeUrl);

    expect(parsed.origin).toBe('https://www.facebook.com');
    expect(parsed.pathname).toBe('/v26.0/dialog/oauth');
    expect(parsed.searchParams.get('client_id')).toBe('mock_meta_app_id');
    expect(parsed.searchParams.get('config_id')).toBe('123456789012345');
    expect(parsed.searchParams.get('redirect_uri')).toBe(
      'https://postqueue-v3-production.up.railway.app/api/oauth/instagram/callback'
    );
    expect(parsed.searchParams.get('response_type')).toBe('code');
    expect(parsed.searchParams.get('override_default_response_type')).toBe('true');
    expect(parsed.searchParams.get('state')).toBe(state);

    // Must NEVER use legacy direct Instagram Login URL or enable_fb_login=0
    expect(authorizeUrl).not.toContain('instagram.com/oauth/authorize');
    expect(authorizeUrl).not.toContain('enable_fb_login=0');
  });

  it('Fails gracefully when META_LOGIN_CONFIG_ID is missing', () => {
    const prev = process.env.META_LOGIN_CONFIG_ID;
    process.env.META_LOGIN_CONFIG_ID = '';
    expect(() => env.services.accounts.startOAuthFlow({ workspaceId: 1 })).toThrow(
      /META_LOGIN_CONFIG_ID/
    );
    process.env.META_LOGIN_CONFIG_ID = prev;
  });

  it('Successful Unified Login callback connects Business account, encrypts token, saves permissions & subscribes webhooks', async () => {
    const { state } = env.services.accounts.startOAuthFlow({ workspaceId: 1 });
    const out = await env.services.accounts.handleOAuthCallback({
      code: 'valid_unified_code_123#_',
      state,
    });

    expect(out.ok).toBe(true);
    expect(out.account?.username).toBe('myskinvilena');
    expect(out.account?.hasToken).toBe(true);
    expect(out.account?.authMethod).toBe('unified_login');
    expect(out.account?.webhookSubscribed).toBe(true);
    expect(out.account?.connectionStatus).toBe('connected');
    expect(out.account?.permissions.map((p) => p.scope)).toEqual(
      expect.arrayContaining([
        'instagram_basic',
        'instagram_manage_messages',
        'instagram_manage_comments',
        'instagram_content_publish',
        'instagram_manage_insights',
      ])
    );

    // Token NEVER leaked in API response
    expect(JSON.stringify(out.account)).not.toContain('EAA_mock_unified_token');

    // Decrypted token stored safely on backend
    const decrypted = env.services.accounts.getDecryptedToken(out.account!.id);
    expect(decrypted).toContain('EAA_mock_unified_token');
  });

  it('Handles callback cancellation, invalid state, reused state, expired session, and failed token exchange', async () => {
    // Cancellation
    const cancel = await env.services.accounts.handleOAuthCallback({
      error: 'access_denied',
      errorReason: 'user_denied',
      errorDescription: 'User cancelled login',
    });
    expect(cancel.ok).toBe(false);
    expect(cancel.errorCode).toBe('USER_CANCELLED');

    // Invalid state
    const badState = await env.services.accounts.handleOAuthCallback({
      code: 'abc',
      state: 'tampered_state',
    });
    expect(badState.ok).toBe(false);
    expect(badState.errorCode).toBe('INVALID_STATE');

    // Expired session
    const { state: expState } = env.services.accounts.startOAuthFlow({ workspaceId: 1 });
    env.dbCtx.raw
      .prepare("UPDATE oauth_sessions SET expires_at = '2020-01-01T00:00:00.000Z' WHERE state = ?")
      .run(expState);
    const expired = await env.services.accounts.handleOAuthCallback({
      code: 'abc',
      state: expState,
    });
    expect(expired.ok).toBe(false);
    expect(expired.errorCode).toBe('SESSION_EXPIRED');

    // Token exchange failure
    const { state: exState } = env.services.accounts.startOAuthFlow({ workspaceId: 1 });
    env.mockIg.nextTokenExchangeError = 'Invalid verification code format';
    const exFail = await env.services.accounts.handleOAuthCallback({
      code: 'bad_code',
      state: exState,
    });
    expect(exFail.ok).toBe(false);
    expect(exFail.errorCode).toBe('TOKEN_EXCHANGE_FAILED');

    // State cannot be reused after failure
    const reused = await env.services.accounts.handleOAuthCallback({
      code: 'bad_code',
      state: exState,
    });
    expect(reused.ok).toBe(false);
    expect(reused.errorCode).toBe('STATE_REUSED');
  });

  it('HTTP OAuth start & callback routes handle Unified Login redirect and error handling', async () => {
    const loginRes = await request(env.app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'password123' });
    const jwt = loginRes.body.token as string;

    const startRes = await request(env.app)
      .get('/api/oauth/instagram/start')
      .set('Authorization', `Bearer ${jwt}`);
    expect(startRes.status).toBe(200);
    expect(startRes.body.authorizeUrl).toContain('https://www.facebook.com/v26.0/dialog/oauth');
    expect(startRes.body.authorizeUrl).toContain('config_id=123456789012345');

    const cbRes = await request(env.app)
      .get(`/api/oauth/instagram/callback?code=http_code_1&state=${encodeURIComponent(startRes.body.state)}`)
      .set('Accept', 'application/json');
    expect(cbRes.status).toBe(200);
    expect(cbRes.body.ok).toBe(true);
    expect(cbRes.body.account.username).toBe('myskinvilena');
  });

  it('Rejects personal Instagram accounts or empty portfolio selections with clear explanation', async () => {
    const { state } = env.services.accounts.startOAuthFlow({ workspaceId: 1 });
    env.mockIg.nextOAuthProfile = { username: 'personal_user', accountType: 'PERSONAL' };
    const res = await env.services.accounts.handleOAuthCallback({ code: 'ok', state });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('PERSONAL_ACCOUNT_UNSUPPORTED');
    expect(res.error).toContain('Business or Creator');
  });

  it('Token renewal succeeds and revoked token pauses account & notifies', async () => {
    // Force expiring 60-day token path
    env.mockIg.nextTokenExpiresIn = 5_184_000;
    const { state } = env.services.accounts.startOAuthFlow({ workspaceId: 1 });
    const conn = await env.services.accounts.handleOAuthCallback({ code: 'ok', state });
    const accId = conn.account!.id;

    const oldCreated = new Date(Date.now() - 48 * 3_600_000).toISOString();
    const soonExpiry = new Date(Date.now() + 5 * 86_400_000).toISOString();
    env.dbCtx.raw
      .prepare('UPDATE account_credentials SET token_created_at = ?, expires_at = ? WHERE account_id = ?')
      .run(oldCreated, soonExpiry, accId);

    const beforeToken = env.services.accounts.getDecryptedToken(accId);
    const refreshRes = await env.services.accounts.refreshEligibleTokens();
    expect(refreshRes.refreshed).toBe(1);

    const afterToken = env.services.accounts.getDecryptedToken(accId);
    expect(afterToken).not.toBe(beforeToken);
    expect(afterToken).toContain('EAA_mock_refreshed_token');

    // Revoked token detection (code 190)
    env.mockIg.nextRefreshError = { message: 'Error validating access token: Session invalidated', code: 190 };
    const ok = await env.services.accounts.refreshTokenForAccount(accId);
    expect(ok).toBe(false);
    const acct = env.services.accounts.getAccount(accId)!;
    expect(acct.connectionStatus).toBe('revoked');
    expect(acct.publishingPaused).toBe(true);
    expect(acct.automationsPaused).toBe(true);
    expect(acct.needsReconnect).toBe(true);
    expect(env.services.notifications.unreadCount()).toBeGreaterThan(0);
  });

  it('Reconnects existing account, enforces identity match, and isolates credentials across accounts', async () => {
    const a1 = env.services.accounts.createManualAccount({
      name: 'Vilena',
      username: 'myskinvilena',
      igUserId: 'ig_acc_1',
      accessToken: 'EAA_token_secret_1',
    });
    const a2 = env.services.accounts.createManualAccount({
      name: 'Trueform',
      username: 'trueform_fit',
      igUserId: 'ig_acc_2',
      accessToken: 'EAA_token_secret_2',
    });

    // Identity mismatch prevented on reconnect
    const { state: misState } = env.services.accounts.startOAuthFlow({
      workspaceId: 1,
      reconnectAccountId: a1.id,
    });
    env.mockIg.nextOAuthProfile = { userId: 'ig_acc_2', username: 'trueform_fit' };
    const misRes = await env.services.accounts.handleOAuthCallback({ code: 'ok', state: misState });
    expect(misRes.ok).toBe(false);
    expect(misRes.errorCode).toBe('IDENTITY_MISMATCH');

    // Valid reconnect restores connected state
    const { state: okState } = env.services.accounts.startOAuthFlow({
      workspaceId: 1,
      reconnectAccountId: a1.id,
    });
    env.mockIg.nextOAuthProfile = { userId: 'ig_acc_1', username: 'myskinvilena' };
    const okRes = await env.services.accounts.handleOAuthCallback({ code: 'ok', state: okState });
    expect(okRes.ok).toBe(true);
    expect(okRes.account?.id).toBe(a1.id);

    // Credentials & contacts stay strictly isolated across accounts
    expect(env.services.accounts.getDecryptedToken(a1.id)).not.toBe('EAA_token_secret_2');
    expect(env.services.accounts.getDecryptedToken(a2.id)).toBe('EAA_token_secret_2');

    const c1 = env.services.contacts.upsertFromInteraction({
      accountId: a1.id,
      igScopedUserId: 'sc_1',
      username: 'shared_handle',
    });
    const c2 = env.services.contacts.upsertFromInteraction({
      accountId: a2.id,
      igScopedUserId: 'sc_2',
      username: 'shared_handle',
    });
    expect(c1.id).not.toBe(c2.id);
    expect(c1.account_id).toBe(a1.id);
    expect(c2.account_id).toBe(a2.id);
  });
});
