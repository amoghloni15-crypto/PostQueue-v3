import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createTestEnv, TestEnv } from './helpers/testHarness';
import { openDatabase } from '../server/src/db/database';
import { runMigrations } from '../server/src/db/migrate';
import { encryptSecret, decryptSecret } from '../server/src/utils/crypto';
import { addMinutesToSlot, addCalendarDays } from '../server/src/utils/timezone';

describe('Scheduling, Timezone & Publishing Reliability (Scenarios 1–17 + Migration)', () => {
  let env: TestEnv;

  beforeEach(async () => {
    env = await createTestEnv();
  });

  afterEach(() => {
    env.cleanup();
  });

  function seedAccountAndFolder(videoCount: number) {
    const acc = env.services.accounts.createManualAccount({
      name: 'Vilena',
      username: 'myskinvilena',
      igUserId: '178414000000999',
      accessToken: 'valid_test_token',
      timezone: 'Asia/Kolkata',
    });
    const folder = env.services.media.upsertFolder({
      accountId: acc.id,
      name: 'SkinLuxe Reels',
    });
    const folderId = String(folder.id);
    for (let i = 1; i <= videoCount; i++) {
      env.services.media.createAsset({
        accountId: acc.id,
        folderId,
        name: `trimmer_${String(i).padStart(3, '0')}.mp4`,
        cloudinaryUrl: `https://res.cloudinary.com/mock/video/${i}.mp4`,
      });
    }
    return { accountId: acc.id, folderId };
  }

  it('Scenarios 1–7: Schedules 600 unique videos over 30 days (20/day: 05:30–05:48 & 22:30–22:48 IST) with zero repeats', () => {
    const { accountId, folderId } = seedAccountAndFolder(600);

    const res = env.services.scheduling.commitSmartSchedule({
      accountId,
      startDate: '2027-01-01',
      days: 30,
      timezone: 'Asia/Kolkata',
      selectionMode: 'once_before_repeat',
      allowRepetition: false,
      allowPastForTest: true,
      blocks: [
        { startTime: '05:30', intervalMins: 2, sources: [{ folderId, count: 10 }] },
        { startTime: '22:30', intervalMins: 2, sources: [{ folderId, count: 10 }] },
      ],
      captions: 'Comment "TRIM" ✨\n---\nComment "TRIM" 💕',
    });

    expect(res.ok).toBe(true);
    expect(res.summary.plannedCount).toBe(600);
    expect(res.summary.uniqueVideosCount).toBe(600);
    expect(res.summary.repeatedVideosCount).toBe(0);

    // Verify DB rows
    const posts = env.dbCtx.raw
      .prepare('SELECT * FROM scheduled_posts WHERE account_id = ? ORDER BY scheduled_at_utc ASC')
      .all(accountId) as Array<{
      media_id: string;
      scheduled_date: string;
      scheduled_time: string;
      scheduled_at_utc: string;
    }>;

    expect(posts.length).toBe(600);
    const uniqueMediaIds = new Set(posts.map((p) => p.media_id));
    expect(uniqueMediaIds.size).toBe(600);

    // Day 1 verification: 20 posts/day; morning 05:30..05:48; evening 22:30..22:48
    const day1 = posts.filter((p) => p.scheduled_date === '2027-01-01');
    expect(day1.length).toBe(20);
    expect(day1[0].scheduled_time).toBe('05:30');
    expect(day1[9].scheduled_time).toBe('05:48');
    expect(day1[10].scheduled_time).toBe('22:30');
    expect(day1[19].scheduled_time).toBe('22:48');

    // Scenario 9: 05:30 IST === 00:00:00.000Z UTC
    expect(day1[0].scheduled_at_utc).toBe('2027-01-01T00:00:00.000Z');
  });

  it('Scenarios 8, 10, 11: Handles midnight, month, leap-year, and year rollovers accurately in Asia/Kolkata', () => {
    // Midnight rollover: 23:55 + 10m -> next day 00:05
    const mid = addMinutesToSlot('2026-12-31', '23:55', 10, 'Asia/Kolkata');
    expect(mid.date).toBe('2027-01-01');
    expect(mid.time).toBe('00:05');

    // Month rollover
    expect(addCalendarDays('2027-01-31', 1, 'Asia/Kolkata')).toBe('2027-02-01');

    // Leap-year rollover (2028 is leap year; 2027 is not)
    expect(addCalendarDays('2028-02-28', 1, 'Asia/Kolkata')).toBe('2028-02-29');
    expect(addCalendarDays('2028-02-29', 1, 'Asia/Kolkata')).toBe('2028-03-01');
    expect(addCalendarDays('2027-02-28', 1, 'Asia/Kolkata')).toBe('2027-03-01');
  });

  it('Scenario 12: Detects insufficient video inventory without silently creating partial schedule', () => {
    const { accountId, folderId } = seedAccountAndFolder(420);

    const res = env.services.scheduling.commitSmartSchedule({
      accountId,
      startDate: '2027-01-01',
      days: 30,
      timezone: 'Asia/Kolkata',
      selectionMode: 'once_before_repeat',
      allowRepetition: false,
      allowPastForTest: true,
      blocks: [
        { startTime: '05:30', intervalMins: 2, sources: [{ folderId, count: 10 }] },
        { startTime: '22:30', intervalMins: 2, sources: [{ folderId, count: 10 }] },
      ],
    });

    expect(res.ok).toBe(false);
    expect(res.insufficientInventory?.message).toBe(
      '600 posts requested. 420 eligible unique videos available. 180 additional videos are required.'
    );
    const count = (
      env.dbCtx.raw.prepare('SELECT COUNT(*) as n FROM scheduled_posts').get() as { n: number }
    ).n;
    expect(count).toBe(0);
  });

  it('Scenarios 13 & 14: Prevents duplicate batch submissions and rolls back entire batch on failure', () => {
    const { accountId, folderId } = seedAccountAndFolder(10);

    const first = env.services.scheduling.commitSmartSchedule({
      accountId,
      startDate: '2027-02-01',
      days: 1,
      idempotencyKey: 'unique-batch-key-1',
      allowPastForTest: true,
      blocks: [{ startTime: '09:00', intervalMins: 2, sources: [{ folderId, count: 5 }] }],
    });
    expect(first.ok).toBe(true);
    expect(first.summary.plannedCount).toBe(5);

    const dup = env.services.scheduling.commitSmartSchedule({
      accountId,
      startDate: '2027-02-01',
      days: 1,
      idempotencyKey: 'unique-batch-key-1',
      allowPastForTest: true,
      blocks: [{ startTime: '09:00', intervalMins: 2, sources: [{ folderId, count: 5 }] }],
    });
    expect(dup.duplicatePrevented).toBe(true);

    const afterDup = (
      env.dbCtx.raw.prepare('SELECT COUNT(*) as n FROM scheduled_posts').get() as { n: number }
    ).n;
    expect(afterDup).toBe(5);

    // Mid-batch rollback test
    expect(() =>
      env.services.scheduling.commitSmartSchedule({
        accountId,
        startDate: '2027-02-02',
        days: 1,
        allowPastForTest: true,
        simulateRollbackError: true,
        blocks: [{ startTime: '09:00', intervalMins: 2, sources: [{ folderId, count: 5 }] }],
      })
    ).toThrow();

    const afterRollback = (
      env.dbCtx.raw.prepare('SELECT COUNT(*) as n FROM scheduled_posts').get() as { n: number }
    ).n;
    expect(afterRollback).toBe(5);
  });

  it('Scenario 15: Paused or disabled accounts do not consume publishing retry attempts', async () => {
    const { accountId } = seedAccountAndFolder(1);
    const post = env.services.scheduling.upsertSinglePost({
      accountId,
      name: 'paused_test.mp4',
      cloudinaryUrl: 'https://res.cloudinary.com/mock/1.mp4',
      date: '2020-01-01',
      time: '09:00',
      timezone: 'Asia/Kolkata',
      status: 'scheduled',
    });

    env.services.accounts.pauseAccountActivity(accountId, { publishing: true });
    const claimed = env.services.publishing.claimDuePosts(5);
    expect(claimed.length).toBe(0);

    const row = env.dbCtx.raw
      .prepare('SELECT status, retry_count FROM scheduled_posts WHERE id = ?')
      .get(String(post.id)) as { status: string; retry_count: number };
    expect(row.status).toBe('scheduled');
    expect(row.retry_count).toBe(0);
  });

  it('Scenarios 16 & 17: Crash recovery uses publishing_started_at and uncertain publish reconciles instead of blind repost', async () => {
    const { accountId } = seedAccountAndFolder(2);

    // Item 1: Created 30 days ago, but started publishing 5 minutes ago -> should recover!
    const oldCreated = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const recentPub = new Date(Date.now() - 5 * 60_000).toISOString();
    env.dbCtx.raw
      .prepare(
        `INSERT INTO scheduled_posts
          (id, account_id, name, cloudinary_url, scheduled_date, scheduled_time, timezone,
           scheduled_at_utc, status, publishing_started_at, created_at)
         VALUES ('stuck_recent', ?, 'v1.mp4', 'https://mock/1.mp4', '2027-01-01', '05:30',
                 'Asia/Kolkata', '2027-01-01T00:00:00.000Z', 'publishing', ?, ?)`
      )
      .run(accountId, recentPub, oldCreated);

    await env.services.publishing.recoverOnStartup('reschedule_spaced');
    const recovered = env.dbCtx.raw
      .prepare("SELECT status FROM scheduled_posts WHERE id = 'stuck_recent'")
      .get() as { status: string };
    expect(recovered.status).toBe('scheduled');

    // Scenario 17: Uncertain publish outcome marks needs_review and preserves container
    const p2 = env.services.scheduling.upsertSinglePost({
      accountId,
      name: 'uncertain.mp4',
      cloudinaryUrl: 'https://mock/2.mp4',
      date: '2020-01-01',
      time: '09:00',
      status: 'scheduled',
    });
    env.mockIg.nextPublishError = {
      uncertain: true,
      error: { message: 'Gateway timeout 504', statusCode: 504 },
    };
    const [claimed] = env.services.publishing.claimDuePosts(1);
    const out = await env.services.publishing.processPost(claimed);
    expect(out.status).toBe('needs_review');

    const row = env.dbCtx.raw
      .prepare('SELECT status, ig_container_id, failure_type FROM scheduled_posts WHERE id = ?')
      .get(String(p2.id)) as { status: string; ig_container_id: string; failure_type: string };
    expect(row.status).toBe('needs_review');
    expect(row.failure_type).toBe('uncertain');
    expect(row.ig_container_id).toBeTruthy();
  });

  it('Migrates an existing PostQueue v2 SQLite DB with verified backup and intact encrypted tokens', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pq-v2-mig-'));
    const dbPath = path.join(tmpDir, 'postqueue.db');
    const bkDir = path.join(tmpDir, 'backups');
    const encKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    const ctx = openDatabase(dbPath, bkDir);
    const enc = encryptSecret('real_v2_ig_token_123', encKey);
    ctx.raw.exec(`
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE profiles (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, username TEXT NOT NULL,
        instagram_account_id TEXT NOT NULL, access_token_enc TEXT NOT NULL, token_iv TEXT NOT NULL,
        token_tag TEXT NOT NULL, token_expires_at TEXT, is_active INTEGER DEFAULT 1,
        created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE queue (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, size INTEGER, cloudinary_url TEXT,
        caption TEXT, hashtags TEXT, date TEXT, time TEXT, type TEXT, status TEXT,
        timezone TEXT, retry_count INTEGER, retry_after TEXT, ig_post_id TEXT,
        ig_container_id TEXT, error TEXT, posted_at TEXT, scheduled_at TEXT,
        profile_id INTEGER, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE folders (id TEXT PRIMARY KEY, name TEXT UNIQUE, color TEXT, profile_id INTEGER, created_at TEXT);
      CREATE TABLE folder_videos (id TEXT PRIMARY KEY, folder_id TEXT, name TEXT, cloudinary_url TEXT, size INTEGER, created_at TEXT);
      CREATE TABLE logs (id INTEGER PRIMARY KEY AUTOINCREMENT, level TEXT, message TEXT, item_id TEXT, meta TEXT, profile_id INTEGER, created_at TEXT);
    `);
    ctx.raw
      .prepare(
        `INSERT INTO profiles (id, name, username, instagram_account_id, access_token_enc, token_iv, token_tag)
         VALUES (1, 'Vilena', 'myskinvilena', '17841400001', ?, ?, ?)`
      )
      .run(enc.enc, enc.iv, enc.tag);
    ctx.raw
      .prepare(
        `INSERT INTO queue (id, name, cloudinary_url, caption, date, time, status, timezone, profile_id)
         VALUES ('q1', 'reel1.mp4', 'https://mock/1.mp4', 'Comment TRIM', '2027-03-01', '05:30', 'scheduled', 'Asia/Kolkata', 1)`
      )
      .run();
    ctx.raw
      .prepare(`INSERT INTO settings (key, value) VALUES ('caption_pool_1', 'Cap A\n---\nCap B')`)
      .run();

    const report = await runMigrations(ctx.raw, bkDir, {
      encryptionKey: encKey,
      defaultAdminUsername: 'admin',
      defaultAdminPassword: 'password123',
      defaultTimezone: 'Asia/Kolkata',
    });

    expect(report.isUpgradeFromV2).toBe(true);
    expect(report.backupPath).toBeTruthy();
    expect(fs.existsSync(report.backupPath!)).toBe(true);
    expect(report.postCounts.instagram_accounts).toBe(1);
    expect(report.postCounts.scheduled_posts).toBe(1);
    expect(report.tokensVerified).toBe(1);

    const cred = ctx.raw
      .prepare('SELECT access_token_enc, token_iv, token_tag FROM account_credentials WHERE account_id = 1')
      .get() as { access_token_enc: string; token_iv: string; token_tag: string };
    expect(decryptSecret(cred.access_token_enc, cred.token_iv, cred.token_tag, encKey)).toBe(
      'real_v2_ig_token_123'
    );

    const sp = ctx.raw
      .prepare("SELECT scheduled_at_utc FROM scheduled_posts WHERE id = 'q1'")
      .get() as { scheduled_at_utc: string };
    expect(sp.scheduled_at_utc).toBe('2027-03-01T00:00:00.000Z');

    ctx.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
