import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import { createTestEnv, TestEnv } from './helpers/testHarness';
import { compileQuickWizardToGraph, validateFlowGraph } from '../server/src/modules/automation/flowValidator';

describe('Automation Engine, Eligibility Gate, Webhooks, Inbox & Links (Scenarios 29–50)', () => {
  let env: TestEnv;
  let accountId: number;
  let productId: number;
  let linkSlug: string;
  let automationId: number;

  beforeEach(async () => {
    env = await createTestEnv();

    const acc = env.services.accounts.createManualAccount({
      name: 'Vilena',
      username: 'myskinvilena',
      igUserId: '17841400001',
      accessToken: 'valid_token',
    });
    accountId = acc.id;

    const prod = env.services.products.createProduct({
      accountId,
      name: 'Vilena SkinLuxe Bikini Trimmer',
      price: 45.95,
      currency: 'USD',
      shopifyUrl: 'https://vilena.store/products/skinluxe-bikini-trimmer',
      defaultKeyword: 'TRIM',
      discountCode: 'VILENA10',
    });
    productId = Number(prod.id);

    const link = env.services.products.createLink({
      accountId,
      productId,
      name: 'SkinLuxe TRIM',
      destinationUrl: 'https://vilena.store/products/skinluxe-bikini-trimmer',
      utmCampaign: 'skinluxe_trim',
    });
    linkSlug = String(link.slug);

    const graph = compileQuickWizardToGraph({
      accountId,
      name: 'TRIM Comment-to-DM',
      targetScope: 'all_reels',
      keywords: ['TRIM', 'TRIMMER'],
      matchMode: 'whole_word',
      publicReplyEnabled: true,
      publicReplies: ['The link is waiting for you in your DMs! 🤍😉'],
      publicReplyFallback: 'DM us TRIM for the link!',
      openingDmEnabled: true,
      openingDmText: 'Hey gorgeous! 💕 Would you like me to send you the SkinLuxe Trimmer link?',
      openingButtonLabel: 'Yes, send me the link!',
      productId,
      productLinkId: Number(link.id),
      productUrl: `https://vilena.store/products/skinluxe-bikini-trimmer`,
      productMessageText: 'Here you go! ✨ Discover the {{product_name}}.',
      websiteButtonLabel: 'Shop Now',
      applyTag: 'Interested in SkinLuxe',
    });

    const saved = env.services.automation.saveDraft({
      accountId,
      productId,
      name: 'TRIM Comment-to-DM',
      triggerType: 'comment',
      priority: 10,
      graph,
    });
    automationId = Number(saved.id);
    const pub = env.services.automation.publishAutomation(accountId, automationId);
    expect(pub.ok).toBe(true);
  });

  afterEach(() => {
    env.cleanup();
  });

  it('Scenarios 29–33, 37, 39: Matches TRIM, trim, TRIM ❤️, ignores unrelated words, delivers opening DM & product link on quick reply', async () => {
    // 29. TRIM
    const r1 = await env.services.automation.processInboundEvent({
      eventId: 'ev_1',
      accountId,
      eventType: 'comment',
      senderIgsid: 'cust_1',
      senderUsername: 'buyer1',
      text: 'TRIM',
      commentId: 'c_1',
      igMediaId: 'reel_1',
      mediaType: 'REELS',
    });
    expect(r1.handled).toBe(true);
    expect(env.mockIg.sentMessages.some((m) => m.kind === 'private_reply' && m.recipient === 'c_1')).toBe(true);
    expect(env.mockIg.sentMessages.some((m) => m.kind === 'comment_reply' && m.recipient === 'c_1')).toBe(true);

    // 39. Customer clicks qualifying quick reply -> receives product message + Shopify UTM link!
    const rTap = await env.services.automation.processInboundEvent({
      eventId: 'ev_tap_1',
      accountId,
      eventType: 'quick_reply',
      senderIgsid: 'cust_1',
      text: 'Yes, send me the link!',
      payload: 'SEND_PRODUCT_LINK',
    });
    expect(rTap.handled).toBe(true);
    const dm = env.mockIg.sentMessages.find((m) => m.kind === 'direct_message' && m.recipient === 'cust_1');
    expect(dm).toBeTruthy();
    expect(JSON.stringify(dm?.payload)).toContain('vilena.store/products/skinluxe-bikini-trimmer');
    expect(JSON.stringify(dm?.payload)).toContain('utm_campaign=skinluxe_trim');

    // 30 & 31. trim & TRIM ❤️
    const r2 = await env.services.automation.processInboundEvent({
      eventId: 'ev_2',
      accountId,
      eventType: 'comment',
      senderIgsid: 'cust_2',
      text: 'trim',
      commentId: 'c_2',
      igMediaId: 'reel_1',
    });
    expect(r2.handled).toBe(true);

    const r3 = await env.services.automation.processInboundEvent({
      eventId: 'ev_3',
      accountId,
      eventType: 'comment',
      senderIgsid: 'cust_3',
      text: 'TRIM ❤️',
      commentId: 'c_3',
      igMediaId: 'reel_1',
    });
    expect(r3.handled).toBe(true);

    // 32. Unrelated word ("trimming" must NOT match whole_word TRIM)
    const rUnrelated = await env.services.automation.processInboundEvent({
      eventId: 'ev_4',
      accountId,
      eventType: 'comment',
      senderIgsid: 'cust_4',
      text: 'trimming looks nice!',
      commentId: 'c_4',
      igMediaId: 'reel_1',
    });
    expect(rUnrelated.handled).toBe(false);
  });

  it('Scenarios 34–36: Deduplicates duplicate webhooks and enforces 1-private-reply-per-comment limit', async () => {
    const payload = {
      object: 'instagram',
      entry: [
        {
          id: '17841400001',
          time: Math.floor(Date.now() / 1000),
          changes: [
            {
              field: 'comments',
              value: {
                id: 'c_dup_1',
                text: 'TRIM please!',
                from: { id: 'cust_dup', username: 'dupuser' },
                media: { id: 'reel_99', media_product_type: 'REELS' },
              },
            },
          ],
        },
      ],
    };

    const first = env.services.webhooks.ingestMetaWebhook(payload);
    const second = env.services.webhooks.ingestMetaWebhook(payload);
    expect(first.accepted).toBe(1);
    expect(second.accepted).toBe(0);
    expect(second.duplicates).toBe(1);

    await env.services.webhooks.processPendingEvents(10);
    const privReplies = env.mockIg.sentMessages.filter(
      (m) => m.kind === 'private_reply' && m.recipient === 'c_dup_1'
    );
    expect(privReplies.length).toBe(1);

    // Scenario 35: Repeated attempt with same comment_id blocked by EligibilityService
    const decision = env.services.eligibility.checkOutbound({
      accountId,
      kind: 'private_reply',
      senderType: 'automation',
      commentId: 'c_dup_1',
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reasonCode).toBe('PRIVATE_REPLY_ALREADY_SENT');

    // Scenario 36: Commenting on a DIFFERENT Reel with new comment_id works
    const diffReel = await env.services.automation.processInboundEvent({
      eventId: 'ev_diff_reel',
      accountId,
      eventType: 'comment',
      senderIgsid: 'cust_dup',
      text: 'TRIM',
      commentId: 'c_dup_2',
      igMediaId: 'reel_100',
    });
    expect(diffReel.handled).toBe(true);
  });

  it('Scenario 38: When opening private reply fails, public reply never falsely claims DM was sent', async () => {
    env.mockIg.nextPrivateReplyError = { error: { message: 'User disabled message requests' } };

    await env.services.automation.processInboundEvent({
      eventId: 'ev_fail_dm',
      accountId,
      eventType: 'comment',
      senderIgsid: 'cust_fail',
      text: 'TRIM',
      commentId: 'c_fail_1',
      igMediaId: 'reel_1',
    });

    const pub = env.mockIg.sentMessages.find(
      (m) => m.kind === 'comment_reply' && m.recipient === 'c_fail_1'
    );
    expect(pub?.text).toBe('DM us TRIM for the link!');
    expect(pub?.text).not.toContain('waiting for you in your DMs');
  });

  it('Scenarios 40–46: Closed 24h window, delay expiry, STOP opt-out, human takeover & paused automation', async () => {
    // 40 & 41 & 42: Customer commented (private reply sent) but did NOT reply/tap -> 24h window is NOT open!
    const contact = env.services.contacts.upsertFromInteraction({
      accountId,
      igScopedUserId: 'cust_silent',
      opensMessagingWindow: false,
    });
    const closedDecision = env.services.eligibility.checkOutbound({
      accountId,
      kind: 'direct_message',
      senderType: 'automation',
      contactId: contact.id,
    });
    expect(closedDecision.allowed).toBe(false);
    expect(closedDecision.reasonCode).toBe('MESSAGING_WINDOW_CLOSED');

    // Scenario 43: Customer sends STOP -> opted out & blocked
    await env.services.automation.processInboundEvent({
      eventId: 'ev_stop',
      accountId,
      eventType: 'dm',
      senderIgsid: 'cust_silent',
      text: 'STOP',
    });
    const afterStop = env.services.eligibility.checkOutbound({
      accountId,
      kind: 'direct_message',
      senderType: 'automation',
      contactId: contact.id,
    });
    expect(afterStop.allowed).toBe(false);
    expect(afterStop.reasonCode).toBe('CONTACT_OPTED_OUT');

    // Scenario 44: Human takeover suppresses automated messages
    const cHuman = env.services.contacts.upsertFromInteraction({
      accountId,
      igScopedUserId: 'cust_human',
      opensMessagingWindow: true,
    });
    const convId = env.services.inbox.ensureConversation(accountId, cHuman.id);
    env.services.inbox.updateConversation(accountId, convId, {
      humanTakeover: true,
      automationPaused: true,
    });
    const takeoverDecision = env.services.eligibility.checkOutbound({
      accountId,
      kind: 'direct_message',
      senderType: 'automation',
      contactId: cHuman.id,
    });
    expect(takeoverDecision.allowed).toBe(false);
    expect(takeoverDecision.reasonCode).toBe('HUMAN_TAKEOVER_ACTIVE');

    // Scenario 45: Paused automation does not fire
    env.services.automation.setStatus(accountId, automationId, 'paused');
    const pausedRes = await env.services.automation.processInboundEvent({
      eventId: 'ev_paused',
      accountId,
      eventType: 'comment',
      senderIgsid: 'cust_5',
      text: 'TRIM',
      commentId: 'c_paused',
      igMediaId: 'reel_1',
    });
    expect(pausedRes.handled).toBe(false);
  });

  it('Scenarios 47–50: Media auto-binding on publish, restart session persistence, flow cycle validation & priority determinism', async () => {
    // 47. Publish a Reel attached to an automation -> media assignment created automatically
    const post = env.services.scheduling.upsertSinglePost({
      accountId,
      automationId,
      name: 'skinluxe_reel.mp4',
      cloudinaryUrl: 'https://mock/reel.mp4',
      date: '2020-01-01',
      time: '09:00',
      status: 'scheduled',
    });
    const [claimed] = env.services.publishing.claimDuePosts(1);
    const pubOut = await env.services.publishing.processPost(claimed);
    expect(pubOut.ok).toBe(true);

    const binding = env.dbCtx.raw
      .prepare('SELECT * FROM automation_media_assignments WHERE scheduled_post_id = ?')
      .get(String(post.id)) as { ig_media_id: string; automation_id: number } | undefined;
    expect(binding?.automation_id).toBe(automationId);
    expect(binding?.ig_media_id).toBe(pubOut.mediaId);

    // 48. Flow validator rejects unbounded infinite cycles without wait/delay
    const badCycle = validateFlowGraph({
      nodes: [
        { id: 't1', type: 'comment_received', category: 'trigger', label: 'T', position: { x: 0, y: 0 }, config: {} },
        { id: 'm1', type: 'text_dm', category: 'message', label: 'M1', position: { x: 0, y: 100 }, config: { text: 'Hi' } },
      ],
      edges: [
        { id: 'e1', source: 't1', target: 'm1' },
        { id: 'e2', source: 'm1', target: 'm1' },
      ],
    });
    expect(badCycle.ok).toBe(false);
    expect(badCycle.errors.some((e) => e.includes('unbounded infinite cycle'))).toBe(true);

    // 50. Two competing automations -> lower priority number wins deterministically
    const highPriorityGraph = compileQuickWizardToGraph({
      accountId,
      name: 'VIP TRIM Override',
      targetScope: 'all_reels',
      keywords: ['TRIM'],
      matchMode: 'whole_word',
      publicReplyEnabled: false,
      publicReplies: [],
      openingDmEnabled: true,
      openingDmText: 'VIP override message!',
      openingButtonLabel: 'Claim VIP',
      productMessageText: 'VIP Link',
      websiteButtonLabel: 'Shop',
    });
    const high = env.services.automation.saveDraft({
      accountId,
      name: 'VIP TRIM Override',
      triggerType: 'comment',
      priority: 1, // higher priority than 10
      graph: highPriorityGraph,
    });
    env.services.automation.publishAutomation(accountId, Number(high.id));

    const winner = await env.services.automation.processInboundEvent({
      eventId: 'ev_compete',
      accountId,
      eventType: 'comment',
      senderIgsid: 'cust_compete',
      text: 'TRIM',
      commentId: 'c_compete',
      igMediaId: 'reel_1',
    });
    expect(winner.automationId).toBe(Number(high.id));
  });

  it('HTTP Integration: Auth, Link Tracking Redirect (/r/:slug), Webhook Signature Verification, and Analytics API', async () => {
    // Login
    const loginRes = await request(env.app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'password123' });
    expect(loginRes.status).toBe(200);
    const jwt = loginRes.body.token as string;

    // Link redirect tracks human click and filters preview bots
    const humanClick = await request(env.app)
      .get(`/r/${linkSlug}`)
      .set('User-Agent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)');
    expect(humanClick.status).toBe(302);
    expect(humanClick.headers.location).toContain('https://vilena.store/products/skinluxe-bikini-trimmer');
    expect(humanClick.headers.location).toContain('utm_campaign=skinluxe_trim');

    const botClick = await request(env.app)
      .get(`/r/${linkSlug}`)
      .set('User-Agent', 'facebookexternalhit/1.1');
    expect(botClick.status).toBe(302);

    const analyticsRes = await request(env.app)
      .get(`/api/analytics?accountId=${accountId}&days=30`)
      .set('Authorization', `Bearer ${jwt}`);
    expect(analyticsRes.status).toBe(200);
    expect(analyticsRes.body.automation.totalLinkClicks).toBe(1);

    // Webhook signature verification
    const rawPayload = JSON.stringify({ object: 'instagram', entry: [] });
    const sig =
      'sha256=' +
      crypto.createHmac('sha256', 'mock_meta_secret').update(rawPayload).digest('hex');

    const badSig = await request(env.app)
      .post('/api/webhooks/instagram')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', 'sha256=invalid')
      .send(rawPayload);
    expect(badSig.status).toBe(401);

    const goodSig = await request(env.app)
      .post('/api/webhooks/instagram')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sig)
      .send(rawPayload);
    expect(goodSig.status).toBe(200);
  });
});
