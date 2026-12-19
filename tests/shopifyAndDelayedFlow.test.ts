import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import { createTestEnv, TestEnv } from './helpers/testHarness';

describe('Delayed Flow Sessions, Early Webhooks & Optional Shopify Attribution', () => {
  let env: TestEnv;
  let accountId: number;

  beforeEach(async () => {
    env = await createTestEnv();
    const acc = env.services.accounts.createManualAccount({
      name: 'Vilena',
      username: 'myskinvilena',
      igUserId: '17841400001',
      accessToken: 'valid_token',
    });
    accountId = acc.id;
  });

  afterEach(() => {
    env.cleanup();
  });

  it('Scenario 48: Delayed flow execution persists session cursor across restart and re-checks 24h window', async () => {
    const graph = {
      nodes: [
        {
          id: 't1',
          type: 'dm_received',
          category: 'trigger' as const,
          label: 'DM Trigger',
          position: { x: 0, y: 0 },
          config: { triggerType: 'dm', keywords: ['DETAILS'], matchMode: 'contains' },
        },
        {
          id: 'd1',
          type: 'smart_delay',
          category: 'timing' as const,
          label: 'Delay 10m',
          position: { x: 0, y: 120 },
          config: { delayMinutes: 10 },
        },
        {
          id: 'm1',
          type: 'text_dm',
          category: 'message' as const,
          label: 'Follow-up',
          position: { x: 0, y: 240 },
          config: { text: 'Still interested in SkinLuxe?' },
        },
      ],
      edges: [
        { id: 'e1', source: 't1', target: 'd1' },
        { id: 'e2', source: 'd1', target: 'm1' },
      ],
    };

    const saved = env.services.automation.saveDraft({
      accountId,
      name: 'Delayed DM Followup',
      triggerType: 'dm',
      graph,
    });
    env.services.automation.publishAutomation(accountId, Number(saved.id));

    await env.services.automation.processInboundEvent({
      eventId: 'ev_delay_1',
      accountId,
      eventType: 'dm',
      senderIgsid: 'cust_delay',
      text: 'DETAILS',
    });

    // Session is persisted in waiting_delay with a background_jobs row
    const sess = env.dbCtx.raw
      .prepare("SELECT * FROM automation_sessions WHERE status = 'waiting_delay'")
      .get() as { id: string; contact_id: number } | undefined;
    expect(sess).toBeTruthy();

    // Simulate background job becoming due and running after restart
    env.dbCtx.raw
      .prepare("UPDATE background_jobs SET run_at_utc = '2020-01-01T00:00:00.000Z'")
      .run();
    (env.services.workers as unknown as { isRunning: boolean }).isRunning = true;
    await env.services.workers.runBackgroundJobsTick();

    expect(env.mockIg.sentMessages.some((m) => m.payload?.text === 'Still interested in SkinLuxe?')).toBe(true);

    // Scenario 42: If 24h window expired during delay, follow-up DM is suppressed!
    await env.services.automation.processInboundEvent({
      eventId: 'ev_delay_2',
      accountId,
      eventType: 'dm',
      senderIgsid: 'cust_expired_win',
      text: 'DETAILS',
    });
    const sess2 = env.dbCtx.raw
      .prepare("SELECT id, contact_id FROM automation_sessions WHERE status = 'waiting_delay' ORDER BY started_at DESC LIMIT 1")
      .get() as { id: string; contact_id: number };

    // Expire contact window
    env.dbCtx.raw
      .prepare("UPDATE contacts SET messaging_window_expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?")
      .run(sess2.contact_id);
    env.dbCtx.raw
      .prepare("UPDATE background_jobs SET run_at_utc = '2020-01-01T00:00:00.000Z'")
      .run();
    await env.services.workers.runBackgroundJobsTick();

    const suppressed = env.dbCtx.raw
      .prepare("SELECT status, eligibility_result FROM automation_actions WHERE session_id = ?")
      .get(sess2.id) as { status: string; eligibility_result: string };
    expect(suppressed.status).toBe('suppressed');
    expect(suppressed.eligibility_result).toBe('MESSAGING_WINDOW_CLOSED');
  });

  it('Optional Shopify order webhook verifies HMAC and attributes revenue strictly by UTM campaign', async () => {
    process.env.SHOPIFY_WEBHOOK_SECRET = 'shopify_test_secret';
    const link = env.services.products.createLink({
      accountId,
      name: 'SkinLuxe UTM',
      destinationUrl: 'https://vilena.store/products/skinluxe-bikini-trimmer',
      utmCampaign: 'skinluxe_trim',
    });

    const orderPayload = JSON.stringify({
      id: 90012345,
      order_number: '#1042',
      total_price: '45.95',
      currency: 'USD',
      financial_status: 'paid',
      landing_site: '/products/skinluxe-bikini-trimmer?utm_source=instagram&utm_campaign=skinluxe_trim',
    });

    const hmac = crypto
      .createHmac('sha256', 'shopify_test_secret')
      .update(orderPayload)
      .digest('base64');

    const bad = await request(env.app)
      .post('/api/webhooks/shopify/orders')
      .set('Content-Type', 'application/json')
      .set('X-Shopify-Hmac-Sha256', 'invalid')
      .send(orderPayload);
    expect(bad.status).toBe(401);

    const ok = await request(env.app)
      .post('/api/webhooks/shopify/orders')
      .set('Content-Type', 'application/json')
      .set('X-Shopify-Hmac-Sha256', hmac)
      .send(orderPayload);
    expect(ok.status).toBe(200);
    expect(ok.body.recorded).toBe(true);
    expect(ok.body.attributed).toBe(true);

    const orderRow = env.dbCtx.raw
      .prepare('SELECT attributed_link_id, total_price FROM shopify_orders WHERE shopify_order_id = ?')
      .get('90012345') as { attributed_link_id: number; total_price: number };
    expect(orderRow.attributed_link_id).toBe(Number(link.id));
    expect(orderRow.total_price).toBe(45.95);
  });
});
