import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestEnv, TestEnv } from './helpers/testHarness';

describe('Instagram OAuth, Token Lifecycle & Account Isolation (Scenarios 18–28)', () => {
  let env: TestEnv;

  beforeEach(async () => {
    env = await createTestEnv();
  });

  afterEach(() => {
    env.cleanup();
  });

  it('Scenario 18: Successful OAuth callback connects Business account, encrypts token & subscribes webhooks', async () => {
    const { state } = env.services.accounts.startOAuthFlow({ workspaceId: 1 });
    const out = await env.services.accounts.handleOAuthCallback({
      code: 'valid_auth_code_123#_',
      state,
    });

    expect(out.ok).toBe(true);
    expect(out.account?.username).toBe('myskinvilena');
    expect(out.account?.hasToken).toBe(true);
    expect(out.account?.webhookSubscribed).toBe(true);
    expect(out.account?.connectionStatus).toBe('connected');
    // Ensure token is NEVER exposed in SafeAccountView
    expect(JSON.stringify(out.account)).not.toContain('mock_long_token');
  });

  it('Scenarios 19–22: Handles user cancel, invalid state, expired session, and token exchange failure', async () => {
    // 19. User cancels
    const cancel = await env.services.accounts.handleOAuthCallback({
      error: 'access_denied',
      errorDescription: 'User cancelled login',
    });
    expect(cancel.ok).toBe(false);
    expect(cancel.errorCode).toBe('USER_CANCELLED');

    // 20. Invalid state
    const badState = await env.services.accounts.handleOAuthCallback({
      code: 'abc',
      state: 'tampered_state',
    });
    expect(badState.ok).toBe(false);
    expect(badState.errorCode).toBe('INVALID_STATE');

    // 21. Expired session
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

    // 22. Token exchange failure
    const { state: exState } = env.services.accounts.startOAuthFlow({ workspaceId: 1 });
    env.mockIg.nextTokenExchangeError = 'Invalid OAuth code';
    const exFail = await env.services.accounts.handleOAuthCallback({
      code: 'bad_code',
      state: exState,
    });
    expect(exFail.ok).toBe(false);
    expect(exFail.errorCode).toBe('TOKEN_EXCHANGE_FAILED');

    // State cannot be reused even after failure
    const reused = await env.services.accounts.handleOAuthCallback({
      code: 'bad_code',
      state: exState,
    });
    expect(reused.ok).toBe(false);
    expect(reused.errorCode).toBe('STATE_REUSED');
  });

  it('Rejects personal Instagram accounts with clear explanation', async () => {
    const { state } = env.services.accounts.startOAuthFlow({ workspaceId: 1 });
    env.mockIg.nextOAuthProfile = { username: 'personal_user', accountType: 'PERSONAL' };
    const res = await env.services.accounts.handleOAuthCallback({ code: 'ok', state });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('PERSONAL_ACCOUNT_UNSUPPORTED');
    expect(res.error).toContain('Business or Creator');
  });

  it('Scenarios 23–25: Token renewal succeeds, and revoked token pauses account & notifies', async () => {
    const { state } = env.services.accounts.startOAuthFlow({ workspaceId: 1 });
    const conn = await env.services.accounts.handleOAuthCallback({ code: 'ok', state });
    const accId = conn.account!.id;

    // Force token age >24h and expiry <14d to trigger automatic refresh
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
    expect(afterToken).toContain('mock_refreshed_token');

    // Scenario 24: Revoked token detection (code 190)
    env.mockIg.nextRefreshError = { message: 'Error validating access token: Session invalidated', code: 190 };
    const ok = await env.services.accounts.refreshTokenForAccount(accId);
    expect(ok).toBe(false);
    const acct = env.services.accounts.getAccount(accId)!;
    expect(acct.connectionStatus).toBe('revoked');
    expect(acct.publishingPaused).toBe(true);
    expect(acct.automationsPaused).toBe(true);
    expect(acct.needsReconnect).toBe(true);
    expect(env.services.notifications.unreadCount()).toBeGreaterThan(0);

    // Scenario 25: Missing permissions tracked
    env.dbCtx.raw
      .prepare("UPDATE account_permissions SET granted = 0 WHERE account_id = ? AND scope = 'instagram_business_manage_messages'")
      .run(accId);
    const updated = env.services.accounts.getAccount(accId)!;
    const msgPerm = updated.permissions.find((p) => p.scope === 'instagram_business_manage_messages');
    expect(msgPerm?.granted).toBe(false);
  });

  it('Scenarios 26–28: Reconnects existing account, enforces identity match, and isolates credentials across accounts', async () => {
    const a1 = env.services.accounts.createManualAccount({
      name: 'Vilena',
      username: 'myskinvilena',
      igUserId: 'ig_acc_1',
      accessToken: 'token_secret_1',
    });
    const a2 = env.services.accounts.createManualAccount({
      name: 'Trueform',
      username: 'trueform_fit',
      igUserId: 'ig_acc_2',
      accessToken: 'token_secret_2',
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

    // Scenario 28: Credentials & data never cross account boundaries
    expect(env.services.accounts.getDecryptedToken(a1.id)).not.toBe('token_secret_2');
    expect(env.services.accounts.getDecryptedToken(a2.id)).toBe('token_secret_2');

    // Same username contact on two accounts remains separate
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
