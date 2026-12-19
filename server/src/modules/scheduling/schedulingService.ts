import { SqliteDatabase } from '../../db/sqliteCompat';
import crypto from 'crypto';
import { DateTime } from 'luxon';
import {
  addCalendarDays,
  addMinutesToSlot,
  isValidTimezone,
  localSlotToUtcIso,
} from '../../utils/timezone';
import { extractKeywordsFromCaption } from '../captions/captionService';

export type SelectionMode =
  | 'once_before_repeat'
  | 'never_repeat'
  | 'random'
  | 'sequential'
  | 'least_recently_used'
  | 'least_frequently_used'
  | 'custom_order';

export interface SmartBlockInput {
  startTime: string; // HH:MM
  intervalMins: number;
  jitterMinutes?: number;
  sources: Array<{
    folderId: string;
    count: number;
  }>;
}

export interface SmartScheduleRequest {
  accountId: number;
  startDate: string; // YYYY-MM-DD
  endDate?: string;
  days?: number;
  timezone?: string;
  weekdays?: number[]; // 1=Mon..7=Sun
  excludedDates?: string[];
  blocks: SmartBlockInput[];
  selectionMode?: SelectionMode;
  cooldownDays?: number; // -1 = never repeat ever; 0 = allow after pool exhausted; >0 = N days cooldown
  allowRepetition?: boolean;
  customMediaOrder?: string[];
  captions?: string;
  captionPoolId?: number | null;
  captionRotation?: 'sequential' | 'random' | 'avoid_recent';
  hashtags?: string;
  postType?: 'reel' | 'feed';
  automationMode?:
    | 'none'
    | 'existing'
    | 'by_product'
    | 'by_folder'
    | 'by_caption_keyword';
  automationId?: number | null;
  productId?: number | null;
  idempotencyKey?: string;
  allowPastForTest?: boolean;
  simulateRollbackError?: boolean;
}

interface MediaCandidate {
  id: string;
  folder_id: string | null;
  product_id: number | null;
  name: string;
  cloudinary_url: string;
  file_size: number | null;
  usage_count: number;
  last_used_at: string | null;
  created_at: string;
  last_scheduled_or_posted_at: string | null;
}

export interface PlannedSlot {
  date: string;
  time: string;
  utcIso: string;
  timezone: string;
  blockIndex: number;
  folderId: string;
  media: MediaCandidate;
  caption: string;
  hashtags: string;
  automationId: number | null;
  productId: number | null;
}

export interface SchedulePlanResult {
  ok: boolean;
  insufficientInventory?: {
    requested: number;
    available: number;
    missing: number;
    message: string;
  };
  validationErrors?: string[];
  warnings: string[];
  summary: {
    requestedCount: number;
    plannedCount: number;
    uniqueVideosCount: number;
    repeatedVideosCount: number;
    daysCount: number;
    timezone: string;
    firstSlotLocal: string | null;
    lastSlotLocal: string | null;
    conflictCount: number;
  };
  slots: PlannedSlot[];
}

export class SchedulingService {
  constructor(private readonly db: SqliteDatabase) {}

  private computeDays(req: SmartScheduleRequest, tz: string): string[] {
    let totalDays = req.days || 1;
    if (req.endDate && /^\d{4}-\d{2}-\d{2}$/.test(req.endDate)) {
      const s = DateTime.fromISO(req.startDate, { zone: tz });
      const e = DateTime.fromISO(req.endDate, { zone: tz });
      totalDays = Math.max(1, Math.floor(e.diff(s, 'days').days) + 1);
    }

    const excluded = new Set(req.excludedDates || []);
    const allowedWeekdays =
      req.weekdays && req.weekdays.length ? new Set(req.weekdays) : null;

    const dates: string[] = [];
    for (let i = 0; i < totalDays; i++) {
      const date = addCalendarDays(req.startDate, i, tz);
      if (excluded.has(date)) continue;
      if (allowedWeekdays) {
        const dt = DateTime.fromISO(date, { zone: tz });
        if (!allowedWeekdays.has(dt.weekday)) continue;
      }
      dates.push(date);
    }
    return dates;
  }

  private getFolderCandidates(
    accountId: number,
    folderId: string,
    selectionMode: SelectionMode,
    cooldownDays: number,
    customOrder?: string[]
  ): { candidates: MediaCandidate[]; folderInfo?: { product_id: number | null; default_automation_id: number | null } } {
    const folder = this.db
      .prepare('SELECT id, account_id, product_id, default_automation_id FROM media_folders WHERE id = ?')
      .get(folderId) as
      | { id: string; account_id: number; product_id: number | null; default_automation_id: number | null }
      | undefined;
    if (!folder || folder.account_id !== accountId) {
      throw new Error(`Folder ${folderId} not found or does not belong to account ${accountId}`);
    }

    const rawVideos = this.db
      .prepare(
        `SELECT m.id, m.folder_id, m.product_id, m.name, m.cloudinary_url, m.file_size,
                m.usage_count, m.last_used_at, m.created_at,
                (SELECT MAX(COALESCE(sp.posted_at, sp.scheduled_at_utc))
                 FROM scheduled_posts sp
                 WHERE sp.media_id = m.id AND sp.account_id = m.account_id
                   AND sp.status IN ('scheduled','publishing','posted')) as last_scheduled_or_posted_at,
                (SELECT COUNT(*) FROM scheduled_posts sp
                 WHERE sp.media_id = m.id AND sp.account_id = m.account_id
                   AND sp.status IN ('scheduled','publishing')) as active_scheduled_count
         FROM media_assets m
         WHERE m.account_id = ? AND m.folder_id = ?`
      )
      .all(accountId, folderId) as Array<
      MediaCandidate & { active_scheduled_count: number }
    >;

    const nowMs = Date.now();
    const eligible = rawVideos.filter((v) => {
      if (selectionMode === 'never_repeat' || cooldownDays < 0) {
        return (
          v.usage_count === 0 &&
          v.active_scheduled_count === 0 &&
          !v.last_scheduled_or_posted_at
        );
      }
      if (cooldownDays > 0 && v.last_scheduled_or_posted_at) {
        const lastMs = new Date(v.last_scheduled_or_posted_at).getTime();
        if (nowMs - lastMs < cooldownDays * 86_400_000) {
          return false;
        }
      }
      // For once_before_repeat, prefer not already actively queued if other unused exist
      return true;
    });

    // Order candidates according to selectionMode
    let ordered: MediaCandidate[];
    switch (selectionMode) {
      case 'random':
        ordered = shuffleArray(eligible);
        break;
      case 'sequential':
        ordered = [...eligible].sort((a, b) => a.name.localeCompare(b.name));
        break;
      case 'least_recently_used':
        ordered = [...eligible].sort((a, b) => {
          const at = a.last_scheduled_or_posted_at || a.last_used_at || '';
          const bt = b.last_scheduled_or_posted_at || b.last_used_at || '';
          if (!at && bt) return -1;
          if (at && !bt) return 1;
          return at.localeCompare(bt) || a.usage_count - b.usage_count;
        });
        break;
      case 'least_frequently_used':
        ordered = [...eligible].sort(
          (a, b) =>
            a.usage_count - b.usage_count ||
            a.active_scheduled_count - b.active_scheduled_count ||
            a.created_at.localeCompare(b.created_at)
        );
        break;
      case 'custom_order': {
        const orderMap = new Map((customOrder || []).map((id, idx) => [id, idx]));
        ordered = [...eligible].sort(
          (a, b) => (orderMap.get(a.id) ?? 999_999) - (orderMap.get(b.id) ?? 999_999)
        );
        break;
      }
      case 'never_repeat':
      case 'once_before_repeat':
      default:
        // Prioritize completely unused & unscheduled videos first, then least-used
        ordered = [...eligible].sort((a, b) => {
          const aScore = (a.active_scheduled_count > 0 ? 1000 : 0) + a.usage_count;
          const bScore = (b.active_scheduled_count > 0 ? 1000 : 0) + b.usage_count;
          return aScore - bScore || a.created_at.localeCompare(b.created_at);
        });
        break;
    }

    return {
      candidates: ordered,
      folderInfo: {
        product_id: folder.product_id,
        default_automation_id: folder.default_automation_id,
      },
    };
  }

  private resolveCaptions(req: SmartScheduleRequest): string[] {
    if (req.captions && req.captions.trim()) {
      return req.captions
        .split(/\r?\n---\r?\n|\r?\n\r?\n+/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
    if (req.captionPoolId) {
      const rows = this.db
        .prepare('SELECT body FROM captions WHERE pool_id = ? AND account_id = ? ORDER BY id ASC')
        .all(req.captionPoolId, req.accountId) as Array<{ body: string }>;
      return rows.map((r) => r.body);
    }
    return [];
  }

  private resolveAutomationForSlot(
    req: SmartScheduleRequest,
    folderInfo: { product_id: number | null; default_automation_id: number | null } | undefined,
    caption: string
  ): { automationId: number | null; productId: number | null } {
    const productId = req.productId ?? folderInfo?.product_id ?? null;
    const mode = req.automationMode || (req.automationId ? 'existing' : 'none');

    if (mode === 'none') return { automationId: null, productId };
    if (mode === 'existing') return { automationId: req.automationId ?? null, productId };
    if (mode === 'by_folder') {
      return { automationId: folderInfo?.default_automation_id ?? null, productId };
    }
    if (mode === 'by_product' && productId) {
      const prod = this.db
        .prepare('SELECT default_automation_id FROM products WHERE id = ?')
        .get(productId) as { default_automation_id: number | null } | undefined;
      return { automationId: prod?.default_automation_id ?? null, productId };
    }
    if (mode === 'by_caption_keyword' && caption) {
      const kws = extractKeywordsFromCaption(caption);
      if (kws.length) {
        const activeTriggers = this.db
          .prepare(
            `SELECT a.id, t.keywords_json
             FROM automations a
             JOIN automation_triggers t ON t.version_id = a.active_version_id
             WHERE a.account_id = ? AND a.status = 'active'
             ORDER BY a.priority ASC`
          )
          .all(req.accountId) as Array<{ id: number; keywords_json: string }>;
        for (const tr of activeTriggers) {
          try {
            const list = (JSON.parse(tr.keywords_json) as string[]).map((x) =>
              x.trim().toUpperCase()
            );
            if (kws.some((k) => list.includes(k))) {
              return { automationId: tr.id, productId };
            }
          } catch {
            // ignore
          }
        }
      }
    }
    return { automationId: req.automationId ?? null, productId };
  }

  /**
   * Builds a deterministic schedule plan without mutating the database.
   * Performs strict inventory checks, conflict detection, and timezone conversions.
   */
  planSmartSchedule(req: SmartScheduleRequest): SchedulePlanResult {
    const warnings: string[] = [];
    const validationErrors: string[] = [];

    const account = this.db
      .prepare('SELECT id, timezone, daily_publish_limit FROM instagram_accounts WHERE id = ?')
      .get(req.accountId) as
      | { id: number; timezone: string; daily_publish_limit: number }
      | undefined;

    if (!account) {
      return {
        ok: false,
        validationErrors: ['Instagram account not found'],
        warnings: [],
        summary: {
          requestedCount: 0,
          plannedCount: 0,
          uniqueVideosCount: 0,
          repeatedVideosCount: 0,
          daysCount: 0,
          timezone: 'Asia/Kolkata',
          firstSlotLocal: null,
          lastSlotLocal: null,
          conflictCount: 0,
        },
        slots: [],
      };
    }

    const tz = req.timezone || account.timezone || 'Asia/Kolkata';
    if (!isValidTimezone(tz)) {
      validationErrors.push(`Invalid timezone: ${tz}`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(req.startDate)) {
      validationErrors.push('startDate must be YYYY-MM-DD');
    }
    if (!req.blocks || !req.blocks.length) {
      validationErrors.push('At least one posting block is required');
    }
    if (validationErrors.length) {
      return {
        ok: false,
        validationErrors,
        warnings,
        summary: {
          requestedCount: 0,
          plannedCount: 0,
          uniqueVideosCount: 0,
          repeatedVideosCount: 0,
          daysCount: 0,
          timezone: tz,
          firstSlotLocal: null,
          lastSlotLocal: null,
          conflictCount: 0,
        },
        slots: [],
      };
    }

    const selectionMode: SelectionMode = req.selectionMode || 'once_before_repeat';
    const cooldownDays =
      selectionMode === 'never_repeat' ? -1 : req.cooldownDays ?? 0;

    const dates = this.computeDays(req, tz);
    if (!dates.length) {
      return {
        ok: false,
        validationErrors: ['No active dates match your date range and weekday/exclusion rules'],
        warnings,
        summary: {
          requestedCount: 0,
          plannedCount: 0,
          uniqueVideosCount: 0,
          repeatedVideosCount: 0,
          daysCount: 0,
          timezone: tz,
          firstSlotLocal: null,
          lastSlotLocal: null,
          conflictCount: 0,
        },
        slots: [],
      };
    }

    // Gather folder pools & track per-folder cursor across ALL days and ALL blocks
    const folderPoolMap = new Map<
      string,
      {
        candidates: MediaCandidate[];
        folderInfo?: { product_id: number | null; default_automation_id: number | null };
      }
    >();

    for (const block of req.blocks) {
      if (block.intervalMins < 1) {
        validationErrors.push('Minimum posting interval is 1 minute');
      }
      for (const src of block.sources) {
        if (!src.folderId || src.count < 1) continue;
        if (!folderPoolMap.has(src.folderId)) {
          try {
            folderPoolMap.set(
              src.folderId,
              this.getFolderCandidates(
                req.accountId,
                src.folderId,
                selectionMode,
                cooldownDays,
                req.customMediaOrder
              )
            );
          } catch (err) {
            validationErrors.push((err as Error).message);
          }
        }
      }
    }

    if (validationErrors.length) {
      return {
        ok: false,
        validationErrors,
        warnings,
        summary: {
          requestedCount: 0,
          plannedCount: 0,
          uniqueVideosCount: 0,
          repeatedVideosCount: 0,
          daysCount: dates.length,
          timezone: tz,
          firstSlotLocal: null,
          lastSlotLocal: null,
          conflictCount: 0,
        },
        slots: [],
      };
    }

    // Calculate requested slots per folder
    const folderRequestedCounts = new Map<string, number>();
    let totalRequested = 0;
    for (let dIdx = 0; dIdx < dates.length; dIdx++) {
      let dailyTotal = 0;
      for (const block of req.blocks) {
        for (const src of block.sources) {
          if (!src.folderId || src.count < 1) continue;
          dailyTotal += src.count;
          totalRequested += src.count;
          folderRequestedCounts.set(
            src.folderId,
            (folderRequestedCounts.get(src.folderId) || 0) + src.count
          );
        }
      }
      if (dailyTotal > account.daily_publish_limit) {
        warnings.push(
          `Scheduled ${dailyTotal} posts/day exceeds configured daily limit (${account.daily_publish_limit}).`
        );
      }
    }

    // Check unique inventory per folder & globally
    let totalAvailableUnique = 0;
    const uniqueMediaIdsAll = new Set<string>();
    for (const [folderId, needed] of folderRequestedCounts.entries()) {
      const pool = folderPoolMap.get(folderId)!;
      for (const c of pool.candidates) uniqueMediaIdsAll.add(c.id);
      if (pool.candidates.length < needed && !req.allowRepetition) {
        const available = pool.candidates.length;
        const missing = needed - available;
        return {
          ok: false,
          insufficientInventory: {
            requested: totalRequested,
            available: uniqueMediaIdsAll.size,
            missing: Math.max(missing, totalRequested - uniqueMediaIdsAll.size),
            message: `${totalRequested} posts requested. ${uniqueMediaIdsAll.size} eligible unique videos available. ${Math.max(missing, totalRequested - uniqueMediaIdsAll.size)} additional videos are required.`,
          },
          warnings,
          summary: {
            requestedCount: totalRequested,
            plannedCount: 0,
            uniqueVideosCount: uniqueMediaIdsAll.size,
            repeatedVideosCount: 0,
            daysCount: dates.length,
            timezone: tz,
            firstSlotLocal: null,
            lastSlotLocal: null,
            conflictCount: 0,
          },
          slots: [],
        };
      }
    }
    totalAvailableUnique = uniqueMediaIdsAll.size;

    // If selectionMode is never_repeat and even globally there aren't enough
    if (
      (selectionMode === 'never_repeat' || !req.allowRepetition) &&
      totalAvailableUnique < totalRequested
    ) {
      return {
        ok: false,
        insufficientInventory: {
          requested: totalRequested,
          available: totalAvailableUnique,
          missing: totalRequested - totalAvailableUnique,
          message: `${totalRequested} posts requested. ${totalAvailableUnique} eligible unique videos available. ${totalRequested - totalAvailableUnique} additional videos are required.`,
        },
        warnings,
        summary: {
          requestedCount: totalRequested,
          plannedCount: 0,
          uniqueVideosCount: totalAvailableUnique,
          repeatedVideosCount: 0,
          daysCount: dates.length,
          timezone: tz,
          firstSlotLocal: null,
          lastSlotLocal: null,
          conflictCount: 0,
        },
        slots: [],
      };
    }

    // Track used IDs across ALL blocks & ALL days so every unique video is used once before repeating!
    const usedInPlan = new Set<string>();
    const folderCursors = new Map<string, number>();
    const captions = this.resolveCaptions(req);
    let captionIdx = 0;
    const nextCaption = (): string => {
      if (!captions.length) return '';
      if (req.captionRotation === 'random') {
        return captions[Math.floor(Math.random() * captions.length)];
      }
      const c = captions[captionIdx % captions.length];
      captionIdx++;
      return c;
    };

    const existingUtcSlots = new Set(
      (
        this.db
          .prepare(
            "SELECT scheduled_at_utc FROM scheduled_posts WHERE account_id = ? AND status IN ('scheduled','publishing')"
          )
          .all(req.accountId) as Array<{ scheduled_at_utc: string | null }>
      )
        .map((r) => r.scheduled_at_utc)
        .filter((x): x is string => Boolean(x))
    );

    const slots: PlannedSlot[] = [];
    const nowUtcMs = Date.now();
    let conflictCount = 0;

    for (const dayDate of dates) {
      req.blocks.forEach((block, blockIndex) => {
        // Select videos for this block across its sources
        const blockSelected: Array<{ folderId: string; media: MediaCandidate }> = [];

        for (const src of block.sources) {
          if (!src.folderId || src.count < 1) continue;
          const pool = folderPoolMap.get(src.folderId)!;
          if (!pool.candidates.length) continue;

          for (let k = 0; k < src.count; k++) {
            let chosen: MediaCandidate | undefined;

            if (selectionMode === 'once_before_repeat' || selectionMode === 'never_repeat') {
              // First try unused in this plan
              for (let scan = 0; scan < pool.candidates.length; scan++) {
                const idx = ((folderCursors.get(src.folderId) || 0) + scan) % pool.candidates.length;
                const cand = pool.candidates[idx];
                if (!usedInPlan.has(cand.id)) {
                  chosen = cand;
                  folderCursors.set(src.folderId, (idx + 1) % pool.candidates.length);
                  break;
                }
              }
              if (!chosen && req.allowRepetition && selectionMode !== 'never_repeat') {
                const cur = folderCursors.get(src.folderId) || 0;
                chosen = pool.candidates[cur % pool.candidates.length];
                folderCursors.set(src.folderId, (cur + 1) % pool.candidates.length);
              }
            } else {
              const cur = folderCursors.get(src.folderId) || 0;
              chosen = pool.candidates[cur % pool.candidates.length];
              folderCursors.set(src.folderId, (cur + 1) % pool.candidates.length);
            }

            if (chosen) {
              usedInPlan.add(chosen.id);
              blockSelected.push({ folderId: src.folderId, media: chosen });
            }
          }
        }

        // Assign timestamps cleanly using Luxon (midnight, month, year, leap-year, DST safe!)
        blockSelected.forEach((entry, i) => {
          const jitter =
            block.jitterMinutes && block.jitterMinutes > 0
              ? Math.floor(Math.random() * (block.jitterMinutes * 2 + 1)) - block.jitterMinutes
              : 0;
          const deltaMins = Math.max(0, i * (block.intervalMins || 2) + jitter);
          const slotTime = addMinutesToSlot(dayDate, block.startTime, deltaMins, tz);

          if (!req.allowPastForTest && new Date(slotTime.utcIso).getTime() < nowUtcMs - 60_000) {
            warnings.push(
              `Skipped or flagged past slot ${slotTime.date} ${slotTime.time} (${tz})`
            );
          }
          if (existingUtcSlots.has(slotTime.utcIso)) {
            conflictCount++;
          }

          const caption = nextCaption();
          const folderInfo = folderPoolMap.get(entry.folderId)?.folderInfo;
          const { automationId, productId } = this.resolveAutomationForSlot(
            req,
            folderInfo,
            caption
          );

          slots.push({
            date: slotTime.date,
            time: slotTime.time,
            utcIso: slotTime.utcIso,
            timezone: tz,
            blockIndex,
            folderId: entry.folderId,
            media: entry.media,
            caption,
            hashtags: req.hashtags || '',
            automationId,
            productId,
          });
        });
      });
    }

    if (conflictCount > 0) {
      warnings.push(
        `${conflictCount} generated time slot(s) overlap with existing scheduled posts.`
      );
    }

    const uniquePlanned = new Set(slots.map((s) => s.media.id)).size;

    return {
      ok: true,
      warnings: Array.from(new Set(warnings)),
      summary: {
        requestedCount: totalRequested,
        plannedCount: slots.length,
        uniqueVideosCount: uniquePlanned,
        repeatedVideosCount: slots.length - uniquePlanned,
        daysCount: dates.length,
        timezone: tz,
        firstSlotLocal: slots.length ? `${slots[0].date} ${slots[0].time}` : null,
        lastSlotLocal: slots.length
          ? `${slots[slots.length - 1].date} ${slots[slots.length - 1].time}`
          : null,
        conflictCount,
      },
      slots,
    };
  }

  /**
   * Commits a Smart Schedule atomically in a single SQLite transaction.
   * Guards against duplicate submissions via `idempotencyKey`.
   */
  commitSmartSchedule(req: SmartScheduleRequest): SchedulePlanResult & {
    batchId?: string;
    duplicatePrevented?: boolean;
  } {
    if (req.idempotencyKey) {
      const existing = this.db
        .prepare('SELECT id, total_created, summary_json FROM schedule_batches WHERE idempotency_key = ?')
        .get(req.idempotencyKey) as
        | { id: string; total_created: number; summary_json: string }
        | undefined;
      if (existing) {
        const summary = JSON.parse(existing.summary_json || '{}');
        return {
          ok: true,
          batchId: existing.id,
          duplicatePrevented: true,
          warnings: ['Duplicate schedule submission prevented — existing batch returned.'],
          summary,
          slots: [],
        };
      }
    }

    const plan = this.planSmartSchedule(req);
    if (!plan.ok) return plan;

    const batchId = crypto.randomUUID();
    const insertBatch = this.db.prepare(
      `INSERT INTO schedule_batches
        (id, account_id, idempotency_key, automation_id, selection_mode, cooldown_days,
         total_requested, total_created, status, summary_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
    );
    const insertPost = this.db.prepare(
      `INSERT INTO scheduled_posts
        (id, account_id, batch_id, media_id, automation_id, product_id, name, file_size,
         cloudinary_url, caption, hashtags, scheduled_date, scheduled_time, timezone,
         scheduled_at_utc, post_type, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled')`
    );
    const insertUsage = this.db.prepare(
      `INSERT INTO media_usage (media_id, account_id, scheduled_post_id, outcome)
       VALUES (?, ?, ?, 'scheduled')`
    );
    const updateAsset = this.db.prepare(
      `UPDATE media_assets
       SET usage_count = usage_count + 1, last_used_at = datetime('now'), updated_at = datetime('now')
       WHERE id = ?`
    );

    const tx = this.db.transaction(() => {
      insertBatch.run(
        batchId,
        req.accountId,
        req.idempotencyKey || null,
        req.automationId ?? null,
        req.selectionMode || 'once_before_repeat',
        req.cooldownDays ?? 0,
        plan.summary.requestedCount,
        plan.slots.length,
        JSON.stringify(plan.summary)
      );

      plan.slots.forEach((slot, idx) => {
        if (req.simulateRollbackError && idx === Math.floor(plan.slots.length / 2)) {
          throw new Error('Simulated mid-batch failure for rollback verification');
        }
        const postId = crypto.randomUUID();
        insertPost.run(
          postId,
          req.accountId,
          batchId,
          slot.media.id,
          slot.automationId,
          slot.productId,
          slot.media.name,
          slot.media.file_size,
          slot.media.cloudinary_url,
          slot.caption,
          slot.hashtags,
          slot.date,
          slot.time,
          slot.timezone,
          slot.utcIso,
          req.postType || 'reel'
        );
        insertUsage.run(slot.media.id, req.accountId, postId);
        updateAsset.run(slot.media.id);
      });
    });

    tx();
    return { ...plan, batchId };
  }

  listBatches(accountId: number): Array<Record<string, unknown>> {
    return this.db
      .prepare(
        `SELECT b.*, a.name as automation_name,
          (SELECT COUNT(*) FROM scheduled_posts sp WHERE sp.batch_id = b.id AND sp.status = 'scheduled') as remaining_scheduled,
          (SELECT COUNT(*) FROM scheduled_posts sp WHERE sp.batch_id = b.id AND sp.status = 'posted') as total_posted,
          (SELECT COUNT(*) FROM scheduled_posts sp WHERE sp.batch_id = b.id AND sp.status = 'failed') as total_failed
         FROM schedule_batches b
         LEFT JOIN automations a ON a.id = b.automation_id
         WHERE b.account_id = ?
         ORDER BY b.created_at DESC`
      )
      .all(accountId) as Array<Record<string, unknown>>;
  }

  undoBatch(accountId: number, batchId: string): { deletedPosts: number } {
    const tx = this.db.transaction(() => {
      const del = this.db
        .prepare(
          "DELETE FROM scheduled_posts WHERE batch_id = ? AND account_id = ? AND status IN ('scheduled','pending','paused','failed')"
        )
        .run(batchId, accountId);
      this.db
        .prepare("UPDATE schedule_batches SET status = 'cancelled' WHERE id = ? AND account_id = ?")
        .run(batchId, accountId);
      return { deletedPosts: del.changes };
    });
    return tx();
  }

  pauseBatch(accountId: number, batchId: string, paused: boolean): number {
    const fromStatus = paused ? 'scheduled' : 'paused';
    const toStatus = paused ? 'paused' : 'scheduled';
    const batchStatus = paused ? 'paused' : 'active';
    const tx = this.db.transaction(() => {
      const res = this.db
        .prepare(
          "UPDATE scheduled_posts SET status = ?, updated_at = datetime('now') WHERE batch_id = ? AND account_id = ? AND status = ?"
        )
        .run(toStatus, batchId, accountId, fromStatus);
      this.db
        .prepare('UPDATE schedule_batches SET status = ? WHERE id = ? AND account_id = ?')
        .run(batchStatus, batchId, accountId);
      return res.changes;
    });
    return tx();
  }

  listTemplates(accountId: number): Array<Record<string, unknown>> {
    return this.db
      .prepare('SELECT * FROM schedule_templates WHERE account_id = ? ORDER BY updated_at DESC')
      .all(accountId) as Array<Record<string, unknown>>;
  }

  saveTemplate(input: {
    accountId: number;
    name: string;
    timezone: string;
    config: Record<string, unknown>;
  }): Record<string, unknown> {
    const res = this.db
      .prepare(
        `INSERT INTO schedule_templates (account_id, name, timezone, config_json)
         VALUES (?, ?, ?, ?)`
      )
      .run(input.accountId, input.name.trim(), input.timezone, JSON.stringify(input.config));
    return this.db
      .prepare('SELECT * FROM schedule_templates WHERE id = ?')
      .get(Number(res.lastInsertRowid)) as Record<string, unknown>;
  }

  listQueue(
    accountId: number,
    opts: { status?: string; search?: string; limit?: number; offset?: number } = {}
  ): Array<Record<string, unknown>> {
    const conds = ['sp.account_id = @accountId'];
    const params: Record<string, unknown> = {
      accountId,
      limit: Math.min(opts.limit || 500, 1000),
      offset: opts.offset || 0,
    };
    if (opts.status && opts.status !== 'all') {
      conds.push('sp.status = @status');
      params.status = opts.status;
    }
    if (opts.search && opts.search.trim()) {
      conds.push('(sp.name LIKE @search OR sp.caption LIKE @search)');
      params.search = `%${opts.search.trim()}%`;
    }
    return this.db
      .prepare(
        `SELECT sp.*, a.name as automation_name, p.name as product_name
         FROM scheduled_posts sp
         LEFT JOIN automations a ON a.id = sp.automation_id
         LEFT JOIN products p ON p.id = sp.product_id
         WHERE ${conds.join(' AND ')}
         ORDER BY COALESCE(sp.scheduled_at_utc, sp.created_at) ASC
         LIMIT @limit OFFSET @offset`
      )
      .all(params) as Array<Record<string, unknown>>;
  }

  getQueueStats(accountId: number): Record<string, number> {
    const row = this.db
      .prepare(
        `SELECT
          SUM(CASE WHEN status = 'scheduled' THEN 1 ELSE 0 END) as scheduled,
          SUM(CASE WHEN status = 'publishing' THEN 1 ELSE 0 END) as publishing,
          SUM(CASE WHEN status = 'posted' THEN 1 ELSE 0 END) as posted,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed,
          SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending,
          SUM(CASE WHEN status = 'paused' THEN 1 ELSE 0 END) as paused,
          SUM(CASE WHEN status = 'needs_review' THEN 1 ELSE 0 END) as needs_review,
          COUNT(*) as total
         FROM scheduled_posts
         WHERE account_id = ?`
      )
      .get(accountId) as Record<string, number | null>;
    return {
      scheduled: row.scheduled || 0,
      publishing: row.publishing || 0,
      posted: row.posted || 0,
      failed: row.failed || 0,
      pending: row.pending || 0,
      paused: row.paused || 0,
      needs_review: row.needs_review || 0,
      total: row.total || 0,
    };
  }

  upsertSinglePost(input: {
    id?: string;
    accountId: number;
    mediaId?: string | null;
    automationId?: number | null;
    productId?: number | null;
    name: string;
    fileSize?: number | null;
    cloudinaryUrl?: string | null;
    caption?: string;
    hashtags?: string;
    date?: string | null;
    time?: string;
    timezone?: string;
    postType?: 'reel' | 'feed';
    status?: string;
  }): Record<string, unknown> {
    const id = input.id || crypto.randomUUID();
    const tz = input.timezone || 'Asia/Kolkata';
    let scheduledAtUtc: string | null = null;
    if (input.date && input.time) {
      scheduledAtUtc = localSlotToUtcIso(input.date, input.time, tz);
    }
    const status =
      input.status || (input.cloudinaryUrl && input.date ? 'scheduled' : 'pending');

    this.db
      .prepare(
        `INSERT INTO scheduled_posts
          (id, account_id, media_id, automation_id, product_id, name, file_size,
           cloudinary_url, caption, hashtags, scheduled_date, scheduled_time, timezone,
           scheduled_at_utc, post_type, status, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(id) DO UPDATE SET
           media_id = COALESCE(excluded.media_id, scheduled_posts.media_id),
           automation_id = excluded.automation_id,
           product_id = excluded.product_id,
           name = excluded.name,
           file_size = COALESCE(excluded.file_size, scheduled_posts.file_size),
           cloudinary_url = COALESCE(excluded.cloudinary_url, scheduled_posts.cloudinary_url),
           caption = excluded.caption,
           hashtags = excluded.hashtags,
           scheduled_date = excluded.scheduled_date,
           scheduled_time = excluded.scheduled_time,
           timezone = excluded.timezone,
           scheduled_at_utc = excluded.scheduled_at_utc,
           post_type = excluded.post_type,
           status = excluded.status,
           updated_at = datetime('now')`
      )
      .run(
        id,
        input.accountId,
        input.mediaId ?? null,
        input.automationId ?? null,
        input.productId ?? null,
        input.name,
        input.fileSize ?? null,
        input.cloudinaryUrl ?? null,
        input.caption || '',
        input.hashtags || '',
        input.date || null,
        input.time || '09:00',
        tz,
        scheduledAtUtc,
        input.postType || 'reel',
        status
      );

    return this.db.prepare('SELECT * FROM scheduled_posts WHERE id = ?').get(id) as Record<
      string,
      unknown
    >;
  }

  reschedulePosts(
    accountId: number,
    postIds: string[],
    startDate: string,
    startTime: string,
    intervalMins: number,
    timezone = 'Asia/Kolkata'
  ): number {
    const tx = this.db.transaction(() => {
      let updated = 0;
      const stmt = this.db.prepare(
        `UPDATE scheduled_posts
         SET scheduled_date = ?, scheduled_time = ?, timezone = ?, scheduled_at_utc = ?,
             status = 'scheduled', error = NULL, retry_after_utc = NULL, updated_at = datetime('now')
         WHERE id = ? AND account_id = ? AND status IN ('scheduled','failed','paused','needs_review','pending')`
      );
      postIds.forEach((id, idx) => {
        const slot = addMinutesToSlot(startDate, startTime, idx * Math.max(1, intervalMins), timezone);
        updated += stmt.run(slot.date, slot.time, timezone, slot.utcIso, id, accountId).changes;
      });
      return updated;
    });
    return tx();
  }
}

function shuffleArray<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}
