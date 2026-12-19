import { SqliteDatabase } from '../../db/sqliteCompat';
import crypto from 'crypto';
import { AccountService } from '../accounts/accountService';
import { EligibilityService } from '../eligibility/eligibilityService';
import { ContactService } from '../contacts/contactService';
import { InboxService } from '../inbox/inboxService';
import { ProductService, buildDestinationWithUtm } from '../products/productService';
import { renderCaptionVariables } from '../captions/captionService';
import { getInstagramClient, InstagramMessagePayload } from '../../integrations/instagramClient';
import { matchKeywordRule, MatchMode } from './keywordMatcher';
import { FlowGraph, validateFlowGraph } from './flowValidator';

export interface InboundAutomationEvent {
  eventId: string;
  accountId: number;
  eventType:
    | 'comment'
    | 'live_comment'
    | 'dm'
    | 'story_reply'
    | 'story_mention'
    | 'postback'
    | 'quick_reply'
    | 'referral';
  senderIgsid: string;
  senderUsername?: string | null;
  text?: string;
  payload?: string;
  commentId?: string;
  igMediaId?: string;
  mediaType?: string;
  storyId?: string;
  createdAtIso?: string;
  isEcho?: boolean;
}

export interface TriggerRow {
  id: number;
  automation_id: number;
  version_id: number;
  account_id: number;
  trigger_type: string;
  target_scope: string;
  target_media_ids_json: string;
  keywords_json: string;
  match_mode: MatchMode;
  excluded_keywords_json: string;
  case_sensitive: number;
  normalize_punctuation: number;
  priority: number;
  automation_name: string;
  product_id: number | null;
}

export class AutomationEngine {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly accounts: AccountService,
    private readonly eligibility: EligibilityService,
    private readonly contacts: ContactService,
    private readonly inbox: InboxService,
    private readonly products: ProductService
  ) {}

  listAutomations(accountId: number): Array<Record<string, unknown>> {
    const rows = this.db
      .prepare(
        `SELECT a.*, p.name as product_name,
          (SELECT COUNT(*) FROM automation_media_assignments ama WHERE ama.automation_id = a.id) as assigned_posts_count
         FROM automations a
         LEFT JOIN products p ON p.id = a.product_id
         WHERE a.account_id = ?
         ORDER BY a.priority ASC, a.updated_at DESC`
      )
      .all(accountId) as Array<Record<string, unknown>>;

    return rows.map((a) => {
      const triggerRow = a.active_version_id
        ? (this.db
            .prepare('SELECT keywords_json, target_scope FROM automation_triggers WHERE version_id = ? LIMIT 1')
            .get(a.active_version_id) as { keywords_json: string; target_scope: string } | undefined)
        : undefined;
      let keywords: string[] = [];
      if (triggerRow) {
        try {
          keywords = JSON.parse(triggerRow.keywords_json) as string[];
        } catch {
          keywords = [];
        }
      } else if (a.draft_graph_json) {
        try {
          const g = JSON.parse(String(a.draft_graph_json)) as FlowGraph;
          const trig = g.nodes?.find((n) => n.category === 'trigger');
          if (trig && Array.isArray(trig.config?.keywords)) {
            keywords = trig.config.keywords as string[];
          }
        } catch {
          // ignore
        }
      }
      return {
        ...a,
        keywords,
        targetScope: triggerRow?.target_scope || 'all_posts',
      };
    });
  }

  getAutomation(accountId: number, automationId: number): Record<string, unknown> | null {
    const a = this.db
      .prepare('SELECT * FROM automations WHERE id = ? AND account_id = ?')
      .get(automationId, accountId) as Record<string, unknown> | undefined;
    if (!a) return null;

    const versions = this.db
      .prepare(
        'SELECT id, version_number, is_published, created_at FROM automation_versions WHERE automation_id = ? ORDER BY version_number DESC'
      )
      .all(automationId);

    return {
      ...a,
      draftGraph: safeParse(String(a.draft_graph_json || '{}'), { nodes: [], edges: [] }),
      versions,
    };
  }

  saveDraft(input: {
    id?: number;
    accountId: number;
    productId?: number | null;
    name: string;
    description?: string;
    triggerType?: string;
    priority?: number;
    graph: FlowGraph;
  }): Record<string, unknown> {
    if (input.id) {
      const existing = this.db
        .prepare('SELECT * FROM automations WHERE id = ? AND account_id = ?')
        .get(input.id, input.accountId);
      if (!existing) throw new Error('Automation not found');

      this.db
        .prepare(
          `UPDATE automations SET
            name = ?, description = ?, product_id = ?, trigger_type = ?,
            priority = COALESCE(?, priority), draft_graph_json = ?, updated_at = datetime('now')
           WHERE id = ? AND account_id = ?`
        )
        .run(
          input.name.trim(),
          input.description || '',
          input.productId ?? null,
          input.triggerType || 'comment',
          input.priority ?? null,
          JSON.stringify(input.graph),
          input.id,
          input.accountId
        );
      return this.getAutomation(input.accountId, input.id)!;
    }

    const res = this.db
      .prepare(
        `INSERT INTO automations
          (account_id, product_id, name, description, trigger_type, status, priority, draft_graph_json)
         VALUES (?, ?, ?, ?, ?, 'draft', ?, ?)`
      )
      .run(
        input.accountId,
        input.productId ?? null,
        input.name.trim(),
        input.description || '',
        input.triggerType || 'comment',
        input.priority ?? 100,
        JSON.stringify(input.graph)
      );
    return this.getAutomation(input.accountId, Number(res.lastInsertRowid))!;
  }

  /**
   * Validates the draft graph and publishes an immutable automation_version.
   * Existing active sessions continue running on their pinned version_id!
   */
  publishAutomation(
    accountId: number,
    automationId: number
  ): { ok: boolean; errors?: string[]; automation?: Record<string, unknown> } {
    const auto = this.db
      .prepare('SELECT * FROM automations WHERE id = ? AND account_id = ?')
      .get(automationId, accountId) as
      | { id: number; priority: number; draft_graph_json: string }
      | undefined;
    if (!auto) return { ok: false, errors: ['Automation not found'] };

    const graph = safeParse<FlowGraph>(auto.draft_graph_json, { nodes: [], edges: [] });
    const validation = validateFlowGraph(graph);
    if (!validation.ok) {
      return { ok: false, errors: validation.errors };
    }

    const maxVer = this.db
      .prepare(
        'SELECT COALESCE(MAX(version_number), 0) as v FROM automation_versions WHERE automation_id = ?'
      )
      .get(automationId) as { v: number };
    const nextVersion = maxVer.v + 1;

    const triggers = graph.nodes.filter((n) => n.category === 'trigger');

    const tx = this.db.transaction(() => {
      const verRes = this.db
        .prepare(
          `INSERT INTO automation_versions
            (automation_id, version_number, graph_json, triggers_json, is_published)
           VALUES (?, ?, ?, ?, 1)`
        )
        .run(
          automationId,
          nextVersion,
          JSON.stringify(graph),
          JSON.stringify(triggers.map((t) => t.config))
        );
      const versionId = Number(verRes.lastInsertRowid);

      const insNode = this.db.prepare(
        `INSERT INTO automation_nodes
          (version_id, node_key, node_type, category, label, position_x, position_y, config_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const n of graph.nodes) {
        insNode.run(
          versionId,
          n.id,
          n.type,
          n.category,
          n.label || '',
          n.position?.x || 0,
          n.position?.y || 0,
          JSON.stringify(n.config || {})
        );
      }

      const insEdge = this.db.prepare(
        `INSERT INTO automation_edges
          (version_id, edge_key, source_node_key, target_node_key, source_handle, condition_label)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const e of graph.edges) {
        insEdge.run(
          versionId,
          e.id,
          e.source,
          e.target,
          e.sourceHandle || 'default',
          e.label || ''
        );
      }

      const insTrigger = this.db.prepare(
        `INSERT INTO automation_triggers
          (automation_id, version_id, account_id, trigger_type, target_scope,
           target_media_ids_json, keywords_json, match_mode, excluded_keywords_json,
           case_sensitive, normalize_punctuation, priority)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const tr of triggers) {
        const cfg = tr.config || {};
        insTrigger.run(
          automationId,
          versionId,
          accountId,
          String(cfg.triggerType || 'comment'),
          String(cfg.targetScope || 'all_posts'),
          JSON.stringify(cfg.targetMediaIds || []),
          JSON.stringify(cfg.keywords || []),
          String(cfg.matchMode || 'contains'),
          JSON.stringify(cfg.excludedKeywords || []),
          cfg.caseSensitive ? 1 : 0,
          cfg.normalizePunctuation === false ? 0 : 1,
          auto.priority
        );
      }

      this.db
        .prepare(
          `UPDATE automations
           SET status = 'active', active_version_id = ?, last_error = NULL, updated_at = datetime('now')
           WHERE id = ? AND account_id = ?`
        )
        .run(versionId, automationId, accountId);
    });

    tx();
    return { ok: true, automation: this.getAutomation(accountId, automationId)! };
  }

  setStatus(
    accountId: number,
    automationId: number,
    status: 'active' | 'paused' | 'archived' | 'draft'
  ): boolean {
    const res = this.db
      .prepare(
        "UPDATE automations SET status = ?, updated_at = datetime('now') WHERE id = ? AND account_id = ?"
      )
      .run(status, automationId, accountId);
    return res.changes > 0;
  }

  duplicateAutomation(accountId: number, automationId: number): Record<string, unknown> | null {
    const orig = this.getAutomation(accountId, automationId);
    if (!orig) return null;
    return this.saveDraft({
      accountId,
      productId: (orig.product_id as number | null) ?? null,
      name: `${String(orig.name)} (Copy)`,
      description: String(orig.description || ''),
      triggerType: String(orig.trigger_type || 'comment'),
      priority: Number(orig.priority || 100),
      graph: orig.draftGraph as FlowGraph,
    });
  }

  exportAutomationJson(accountId: number, automationId: number): Record<string, unknown> | null {
    const orig = this.getAutomation(accountId, automationId);
    if (!orig) return null;
    return {
      format: 'postqueue_automation_v3',
      name: orig.name,
      description: orig.description,
      triggerType: orig.trigger_type,
      priority: orig.priority,
      graph: orig.draftGraph,
    };
  }

  // ── Inbound Event Processing ────────────────────────────────────────────────

  async processInboundEvent(event: InboundAutomationEvent): Promise<{
    handled: boolean;
    reason: string;
    automationId?: number;
    actionsExecuted: number;
  }> {
    const acct = this.accounts.getRawAccount(event.accountId);
    if (!acct || !acct.is_active) {
      return { handled: false, reason: 'Account inactive', actionsExecuted: 0 };
    }

    // 1. Prevent infinite echo loops
    if (event.isEcho || event.senderIgsid === acct.ig_user_id) {
      return { handled: false, reason: 'Ignored echo/self event', actionsExecuted: 0 };
    }

    const isDmInteraction = [
      'dm',
      'story_reply',
      'postback',
      'quick_reply',
      'referral',
    ].includes(event.eventType);

    // Best-effort profile enrichment if username not in webhook payload
    let username = event.senderUsername || null;
    if (!username && isDmInteraction) {
      const token = this.accounts.getDecryptedToken(event.accountId);
      if (token) {
        const prof = await getInstagramClient().getScopedUserProfile(
          event.senderIgsid,
          token
        );
        username = prof.username || null;
      }
    }

    const contact = this.contacts.upsertFromInteraction({
      accountId: event.accountId,
      igScopedUserId: event.senderIgsid,
      username,
      sourceMediaId: event.igMediaId || null,
      opensMessagingWindow: isDmInteraction,
    });

    // Record inbound DM into Unified Inbox
    if (isDmInteraction) {
      this.inbox.recordMessage({
        accountId: event.accountId,
        contactId: contact.id,
        direction: 'inbound',
        senderType: 'customer',
        messageType: event.eventType,
        body: event.text || event.payload || `[${event.eventType}]`,
        externalId: event.eventId,
        idempotencyKey: `in_${event.eventId}`,
        windowExpiresAt: contact.messaging_window_expires_at,
      });
    }

    // 2. Handle STOP / UNSUBSCRIBE opt-out keywords immediately
    const trimmedUpper = (event.text || '').trim().toUpperCase();
    if (
      isDmInteraction &&
      ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'OPT OUT', 'OPTOUT'].includes(trimmedUpper)
    ) {
      this.contacts.recordOptOut(event.accountId, contact.id, true, 'dm_stop');
      // Cancel waiting sessions for this contact
      this.db
        .prepare(
          "UPDATE automation_sessions SET status = 'cancelled', updated_at = datetime('now') WHERE contact_id = ? AND account_id = ? AND status IN ('active','waiting_reply','waiting_delay')"
        )
        .run(contact.id, event.accountId);
      return { handled: true, reason: 'Customer opted out via STOP', actionsExecuted: 0 };
    }

    if (acct.automations_paused) {
      return { handled: false, reason: 'Account automations are paused', actionsExecuted: 0 };
    }

    // 3. Check if contact is currently waiting in an active session (e.g. tapped quick reply or answered DM)
    if (isDmInteraction) {
      const waitingSession = this.db
        .prepare(
          `SELECT * FROM automation_sessions
           WHERE account_id = ? AND contact_id = ? AND status = 'waiting_reply'
           ORDER BY updated_at DESC LIMIT 1`
        )
        .get(event.accountId, contact.id) as
        | {
            id: string;
            automation_id: number;
            version_id: number;
            current_node_key: string;
            context_json: string;
          }
        | undefined;

      if (waitingSession) {
        const res = await this.advanceSessionFromNode(
          waitingSession.id,
          waitingSession.automation_id,
          waitingSession.version_id,
          event.accountId,
          contact.id,
          waitingSession.current_node_key,
          'replied',
          {
            ...safeParse<Record<string, unknown>>(waitingSession.context_json, {}),
            lastInboundText: event.text || '',
            lastPayload: event.payload || '',
            eventId: event.eventId,
          }
        );
        return {
          handled: true,
          reason: 'Resumed waiting automation session',
          automationId: waitingSession.automation_id,
          actionsExecuted: res.actionsExecuted,
        };
      }
    }

    // 4. Match active triggers deterministically by priority
    const triggerTypeFilter =
      event.eventType === 'comment' || event.eventType === 'live_comment'
        ? ['comment', 'live_comment']
        : event.eventType === 'story_reply'
        ? ['story_reply']
        : event.eventType === 'story_mention'
        ? ['story_mention']
        : ['dm', 'quick_reply', 'postback', 'referral'];

    const triggers = this.db
      .prepare(
        `SELECT t.*, a.name as automation_name, a.product_id
         FROM automation_triggers t
         JOIN automations a ON a.id = t.automation_id AND a.active_version_id = t.version_id
         WHERE t.account_id = ? AND a.status = 'active'
           AND t.trigger_type IN (${triggerTypeFilter.map(() => '?').join(',')})
         ORDER BY a.priority ASC, a.id ASC`
      )
      .all(event.accountId, ...triggerTypeFilter) as TriggerRow[];

    for (const tr of triggers) {
      if (!this.matchesTargetScope(tr, event)) continue;

      const keywords = safeParse<string[]>(tr.keywords_json, []);
      const excluded = safeParse<string[]>(tr.excluded_keywords_json, []);
      const match = matchKeywordRule(event.text || event.payload || '', {
        keywords,
        matchMode: tr.match_mode,
        excludedKeywords: excluded,
        caseSensitive: Boolean(tr.case_sensitive),
        normalizePunctuation: Boolean(tr.normalize_punctuation),
      });

      if (!match.matched) continue;

      // Update contact attribution if newly matched
      this.contacts.upsertFromInteraction({
        accountId: event.accountId,
        igScopedUserId: event.senderIgsid,
        sourceMediaId: event.igMediaId || null,
        sourceCampaignId: tr.automation_id,
        sourceKeyword: match.matchedKeyword,
      });

      const sessionId = crypto.randomUUID();
      const context = {
        eventId: event.eventId,
        eventType: event.eventType,
        commentId: event.commentId || null,
        commentCreatedAtIso: event.createdAtIso || null,
        igMediaId: event.igMediaId || null,
        matchedKeyword: match.matchedKeyword,
        lastInboundText: event.text || '',
        username: username || '',
      };

      this.db
        .prepare(
          `INSERT INTO automation_sessions
            (id, automation_id, version_id, account_id, contact_id, current_node_key,
             status, trigger_event_id, trigger_comment_id, trigger_ig_media_id, context_json)
           VALUES (?, ?, ?, ?, ?, 'start', 'active', ?, ?, ?, ?)`
        )
        .run(
          sessionId,
          tr.automation_id,
          tr.version_id,
          event.accountId,
          contact.id,
          event.eventId,
          event.commentId || null,
          event.igMediaId || null,
          JSON.stringify(context)
        );

      this.db
        .prepare(
          "UPDATE automations SET stats_triggers = stats_triggers + 1, last_executed_at = datetime('now') WHERE id = ?"
        )
        .run(tr.automation_id);

      const triggerNode = this.db
        .prepare(
          "SELECT node_key FROM automation_nodes WHERE version_id = ? AND category = 'trigger' LIMIT 1"
        )
        .get(tr.version_id) as { node_key: string } | undefined;

      const res = await this.advanceSessionFromNode(
        sessionId,
        tr.automation_id,
        tr.version_id,
        event.accountId,
        contact.id,
        triggerNode?.node_key || 'trigger_1',
        'default',
        context
      );

      return {
        handled: true,
        reason: `Matched automation "${tr.automation_name}" (${match.matchedKeyword})`,
        automationId: tr.automation_id,
        actionsExecuted: res.actionsExecuted,
      };
    }

    return { handled: false, reason: 'No active automation matched event', actionsExecuted: 0 };
  }

  private matchesTargetScope(tr: TriggerRow, event: InboundAutomationEvent): boolean {
    if (event.eventType !== 'comment' && event.eventType !== 'live_comment') {
      return true;
    }
    if (tr.target_scope === 'all_posts' || tr.target_scope === 'future_posts') return true;
    if (tr.target_scope === 'all_reels') {
      return !event.mediaType || event.mediaType.toUpperCase() === 'REELS';
    }
    if (event.igMediaId) {
      const assigned = this.db
        .prepare(
          'SELECT 1 FROM automation_media_assignments WHERE automation_id = ? AND ig_media_id = ?'
        )
        .get(tr.automation_id, event.igMediaId);
      if (assigned) return true;

      const ids = safeParse<string[]>(tr.target_media_ids_json, []);
      if (ids.includes(event.igMediaId)) return true;
    }
    return false;
  }

  async resumeDelayedSession(sessionId: string): Promise<void> {
    const sess = this.db
      .prepare("SELECT * FROM automation_sessions WHERE id = ? AND status = 'waiting_delay'")
      .get(sessionId) as
      | {
          id: string;
          automation_id: number;
          version_id: number;
          account_id: number;
          contact_id: number;
          current_node_key: string;
          context_json: string;
        }
      | undefined;
    if (!sess) return;
    await this.advanceSessionFromNode(
      sess.id,
      sess.automation_id,
      sess.version_id,
      sess.account_id,
      sess.contact_id,
      sess.current_node_key,
      'default',
      safeParse<Record<string, unknown>>(sess.context_json, {})
    );
  }

  private async advanceSessionFromNode(
    sessionId: string,
    automationId: number,
    versionId: number,
    accountId: number,
    contactId: number,
    startNodeKey: string,
    startHandle: string,
    context: Record<string, unknown>
  ): Promise<{ actionsExecuted: number }> {
    const execRes = this.db
      .prepare(
        `INSERT INTO automation_executions (session_id, automation_id, account_id, contact_id, trigger_type, status)
         VALUES (?, ?, ?, ?, ?, 'running')`
      )
      .run(sessionId, automationId, accountId, contactId, String(context.eventType || 'event'));
    const executionId = Number(execRes.lastInsertRowid);

    const nodes = this.db
      .prepare('SELECT * FROM automation_nodes WHERE version_id = ?')
      .all(versionId) as Array<{
      node_key: string;
      node_type: string;
      category: string;
      label: string;
      config_json: string;
    }>;
    const edges = this.db
      .prepare('SELECT * FROM automation_edges WHERE version_id = ?')
      .all(versionId) as Array<{
      source_node_key: string;
      target_node_key: string;
      source_handle: string;
    }>;

    const nodeMap = new Map(nodes.map((n) => [n.node_key, n]));

    const nextKeysFor = (srcKey: string, handle = 'default'): string[] => {
      const exact = edges
        .filter((e) => e.source_node_key === srcKey && e.source_handle === handle)
        .map((e) => e.target_node_key);
      if (exact.length) return exact;
      if (handle !== 'default') return [];
      return edges.filter((e) => e.source_node_key === srcKey).map((e) => e.target_node_key);
    };

    const queue: string[] = nextKeysFor(startNodeKey, startHandle);
    const visitedInPass = new Set<string>();
    let actionsExecuted = 0;
    let pausedForWait = false;

    while (queue.length > 0) {
      const nodeKey = queue.shift()!;
      if (visitedInPass.has(nodeKey)) continue;
      visitedInPass.add(nodeKey);

      const node = nodeMap.get(nodeKey);
      if (!node) continue;
      const cfg = safeParse<Record<string, unknown>>(node.config_json, {});

      if (node.node_type === 'wait_for_response' || node.node_type === 'wait_for_button') {
        const timeoutHours = Number(cfg.timeoutHours || 24);
        const timeoutUtc = new Date(Date.now() + timeoutHours * 3_600_000).toISOString();
        this.db
          .prepare(
            `UPDATE automation_sessions
             SET status = 'waiting_reply', current_node_key = ?, context_json = ?,
                 timeout_at_utc = ?, updated_at = datetime('now')
             WHERE id = ?`
          )
          .run(nodeKey, JSON.stringify(context), timeoutUtc, sessionId);
        pausedForWait = true;
        break;
      }

      if (node.node_type === 'smart_delay') {
        const delayMins = Math.max(0, Number(cfg.delayMinutes || 5));
        if (delayMins > 0) {
          const runAt = new Date(Date.now() + delayMins * 60_000).toISOString();
          this.db
            .prepare(
              `UPDATE automation_sessions
               SET status = 'waiting_delay', current_node_key = ?, wait_until_utc = ?,
                   context_json = ?, updated_at = datetime('now')
               WHERE id = ?`
            )
            .run(nodeKey, runAt, JSON.stringify(context), sessionId);

          this.db
            .prepare(
              `INSERT OR IGNORE INTO background_jobs
                (id, job_type, account_id, payload_json, status, run_at_utc, idempotency_key)
               VALUES (?, 'resume_automation_session', ?, ?, 'pending', ?, ?)`
            )
            .run(
              crypto.randomUUID(),
              accountId,
              JSON.stringify({ sessionId }),
              runAt,
              `delay_${sessionId}_${nodeKey}`
            );
          pausedForWait = true;
          break;
        }
      }

      const stepOutcome = await this.executeNode(
        executionId,
        sessionId,
        automationId,
        accountId,
        contactId,
        node,
        cfg,
        context
      );
      actionsExecuted += stepOutcome.actionCount;

      const handle = stepOutcome.nextHandle || 'default';
      for (const nxt of nextKeysFor(nodeKey, handle)) {
        queue.push(nxt);
      }
      // If opening_private_reply failed, still run any downstream public_comment_reply
      // attached to 'default' so its fallback logic executes (without entering wait_for_response).
      if (node.node_type === 'opening_private_reply' && handle === 'failed') {
        for (const nxt of nextKeysFor(nodeKey, 'default')) {
          const targetNode = nodeMap.get(nxt);
          if (targetNode?.node_type === 'public_comment_reply') {
            queue.push(nxt);
          }
        }
      }
    }

    if (!pausedForWait) {
      this.db
        .prepare(
          `UPDATE automation_sessions
           SET status = 'completed', context_json = ?, completed_at = datetime('now'), updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(JSON.stringify(context), sessionId);
    }

    this.db
      .prepare(
        "UPDATE automation_executions SET status = 'completed', finished_at = datetime('now') WHERE id = ?"
      )
      .run(executionId);

    return { actionsExecuted };
  }

  private async executeNode(
    executionId: number,
    sessionId: string,
    automationId: number,
    accountId: number,
    contactId: number,
    node: { node_key: string; node_type: string; category: string; label: string },
    cfg: Record<string, unknown>,
    context: Record<string, unknown>
  ): Promise<{ actionCount: number; nextHandle?: string }> {
    const contact = this.db
      .prepare('SELECT * FROM contacts WHERE id = ?')
      .get(contactId) as { id: number; ig_scoped_user_id: string; username: string | null } | undefined;
    const acct = this.accounts.getRawAccount(accountId);
    const token = this.accounts.getDecryptedToken(accountId);
    if (!contact || !acct) return { actionCount: 0 };

    const autoRow = this.db
      .prepare('SELECT product_id FROM automations WHERE id = ?')
      .get(automationId) as { product_id: number | null } | undefined;
    const productId = (cfg.productId as number | null | undefined) ?? autoRow?.product_id ?? null;
    const product = productId ? this.products.getProduct(productId) : null;

    let trackedUrl = String(cfg.websiteUrl || product?.shopify_url || '');
    if (cfg.productLinkId) {
      const linkRow = this.db
        .prepare('SELECT * FROM product_links WHERE id = ?')
        .get(Number(cfg.productLinkId)) as
        | {
            slug: string;
            destination_url: string;
            utm_source: string | null;
            utm_medium: string | null;
            utm_campaign: string | null;
            utm_content: string | null;
          }
        | undefined;
      if (linkRow) {
        trackedUrl = buildDestinationWithUtm(linkRow);
      }
    }

    const templateVars = {
      product_name: String(product?.name || ''),
      brand_name: 'Vilena',
      keyword: String(context.matchedKeyword || ''),
      discount_code: String(product?.discount_code || ''),
      product_link: trackedUrl,
      username: contact.username || '',
    };

    // ── Actions ───────────────────────────────────────────────────────────────
    if (node.node_type === 'add_tag' && cfg.tag) {
      this.contacts.addTag(accountId, contactId, String(cfg.tag));
      return { actionCount: 1 };
    }
    if (node.node_type === 'remove_tag' && cfg.tag) {
      this.contacts.removeTag(accountId, contactId, String(cfg.tag));
      return { actionCount: 1 };
    }
    if (node.node_type === 'set_custom_field' && cfg.key) {
      this.contacts.setCustomField(
        accountId,
        contactId,
        String(cfg.key),
        String(cfg.value || '')
      );
      return { actionCount: 1 };
    }
    if (node.node_type === 'open_human_support') {
      const convId = this.inbox.ensureConversation(accountId, contactId);
      this.inbox.updateConversation(accountId, convId, {
        humanTakeover: true,
        automationPaused: true,
        status: 'open',
      });
      this.contacts.addTag(accountId, contactId, 'Needs human support');
      return { actionCount: 1 };
    }

    // ── Logic Conditions ──────────────────────────────────────────────────────
    if (node.category === 'logic') {
      let pass = true;
      if (node.node_type === 'contact_tag_condition' && cfg.tag) {
        const hasTag = this.db
          .prepare('SELECT 1 FROM contact_tags WHERE contact_id = ? AND tag = ?')
          .get(contactId, String(cfg.tag));
        pass = Boolean(hasTag);
      } else if (node.node_type === 'messaging_eligibility_condition') {
        const d = this.eligibility.checkOutbound({
          accountId,
          kind: 'direct_message',
          senderType: 'automation',
          contactId,
        });
        pass = d.allowed;
      } else if (node.node_type === 'random_split') {
        pass = Math.random() < Number(cfg.probability || 0.5);
      }
      return { actionCount: 0, nextHandle: pass ? 'true' : 'false' };
    }

    // ── Public Comment Reply ──────────────────────────────────────────────────
    if (node.node_type === 'public_comment_reply') {
      const commentId = context.commentId ? String(context.commentId) : null;
      const requirePrivateOk = cfg.requirePrivateReplySuccess !== false;
      const privateFailed = context.privateReplySucceeded === false;

      const variations = (cfg.variations as string[] | undefined) || [];
      const fallbacks = (cfg.fallbackVariations as string[] | undefined) || [];
      const pool = requirePrivateOk && privateFailed ? fallbacks : variations;

      if (!pool.length) {
        this.recordAction(executionId, sessionId, accountId, contactId, node.node_key, 'public_comment_reply', null, 'SUPPRESSED_PRIVATE_FAILED', 'suppressed', { commentId });
        return { actionCount: 0 };
      }

      const text = renderCaptionVariables(
        pool[Math.floor(Math.random() * pool.length)],
        templateVars
      );
      const idempotencyKey = `pubreply_${commentId || sessionId}_${node.node_key}`;
      const decision = this.eligibility.checkOutbound({
        accountId,
        kind: 'public_comment_reply',
        senderType: 'automation',
        contactId,
        commentId,
        idempotencyKey,
      });

      if (!decision.allowed || !token || !commentId) {
        this.recordAction(executionId, sessionId, accountId, contactId, node.node_key, 'public_comment_reply', idempotencyKey, decision.reasonCode, 'suppressed', { commentId, text }, decision.reason);
        return { actionCount: 0 };
      }

      const res = await getInstagramClient().replyToComment(commentId, token, text);
      this.recordAction(
        executionId,
        sessionId,
        accountId,
        contactId,
        node.node_key,
        'public_comment_reply',
        idempotencyKey,
        'OK',
        res.ok ? 'executed' : 'failed',
        { commentId, text },
        res.error?.message,
        res.replyId
      );
      return { actionCount: res.ok ? 1 : 0 };
    }

    // ── Opening Private Reply (Comment-to-DM) ─────────────────────────────────
    if (node.node_type === 'opening_private_reply') {
      const commentId = context.commentId ? String(context.commentId) : null;
      const idempotencyKey = `priv_${commentId || sessionId}_${node.node_key}`;
      const decision = this.eligibility.checkOutbound({
        accountId,
        kind: 'private_reply',
        senderType: 'automation',
        contactId,
        commentId,
        commentCreatedAtIso: context.commentCreatedAtIso
          ? String(context.commentCreatedAtIso)
          : null,
        isLiveComment: context.eventType === 'live_comment',
        idempotencyKey,
      });

      if (!decision.allowed || !token || !commentId) {
        context.privateReplySucceeded = false;
        this.recordAction(executionId, sessionId, accountId, contactId, node.node_key, 'private_reply', idempotencyKey, decision.reasonCode, 'suppressed', { commentId }, decision.reason);
        return { actionCount: 0, nextHandle: 'failed' };
      }

      const text = renderCaptionVariables(String(cfg.text || ''), templateVars);
      const payload: InstagramMessagePayload = {};
      if (cfg.interactionType === 'button_web_url' && trackedUrl) {
        payload.attachment = {
          type: 'template',
          payload: {
            template_type: 'button',
            text,
            buttons: [
              {
                type: 'web_url',
                url: trackedUrl,
                title: String(cfg.buttonLabel || 'Shop Now').slice(0, 20),
              },
            ],
          },
        };
      } else {
        payload.text = text;
        if (cfg.buttonLabel) {
          payload.quick_replies = [
            {
              content_type: 'text',
              title: String(cfg.buttonLabel).slice(0, 20),
              payload: String(cfg.buttonPayload || 'YES_SEND_LINK'),
            },
          ];
        }
      }

      const sendRes = await getInstagramClient().sendPrivateReply(
        acct.ig_user_id,
        token,
        commentId,
        payload
      );

      context.privateReplySucceeded = sendRes.ok;
      const status = sendRes.ok ? 'executed' : sendRes.uncertain ? 'uncertain' : 'failed';

      this.recordAction(
        executionId,
        sessionId,
        accountId,
        contactId,
        node.node_key,
        'private_reply',
        idempotencyKey,
        'OK',
        status,
        { commentId, text },
        sendRes.error?.message,
        sendRes.messageId
      );

      if (sendRes.ok) {
        this.db
          .prepare('UPDATE automations SET stats_sent = stats_sent + 1 WHERE id = ?')
          .run(automationId);
        this.inbox.recordMessage({
          accountId,
          contactId,
          direction: 'outbound',
          senderType: 'automation',
          messageType: 'private_reply',
          body: text,
          externalId: sendRes.messageId || null,
          idempotencyKey,
          status: 'accepted',
        });
      }
      return { actionCount: sendRes.ok ? 1 : 0, nextHandle: sendRes.ok ? 'default' : 'failed' };
    }

    // ── Standard Direct Message / Product Link / Quick Replies / Button ───────
    if (
      ['text_dm', 'product_message', 'quick_replies', 'button_message'].includes(node.node_type)
    ) {
      const idempotencyKey = `dm_${sessionId}_${node.node_key}_${String(context.eventId || '')}`;
      const decision = this.eligibility.checkOutbound({
        accountId,
        kind: 'direct_message',
        senderType: 'automation',
        contactId,
        idempotencyKey,
      });

      if (!decision.allowed || !token) {
        this.recordAction(executionId, sessionId, accountId, contactId, node.node_key, 'direct_message', idempotencyKey, decision.reasonCode, 'suppressed', {}, decision.reason);
        return { actionCount: 0, nextHandle: 'timeout' };
      }

      const text = renderCaptionVariables(String(cfg.text || ''), templateVars);
      const payload: InstagramMessagePayload = {};
      if ((node.node_type === 'product_message' || node.node_type === 'button_message') && trackedUrl) {
        payload.attachment = {
          type: 'template',
          payload: {
            template_type: 'button',
            text,
            buttons: [
              {
                type: 'web_url',
                url: trackedUrl,
                title: String(cfg.buttonLabel || 'Shop Now').slice(0, 20),
              },
            ],
          },
        };
      } else {
        payload.text = text;
        if (Array.isArray(cfg.quickReplies) && cfg.quickReplies.length) {
          payload.quick_replies = (cfg.quickReplies as Array<{ title: string; payload?: string }>)
            .slice(0, 13)
            .map((qr) => ({
              content_type: 'text',
              title: qr.title.slice(0, 20),
              payload: qr.payload || qr.title,
            }));
        }
      }

      const sendRes = await getInstagramClient().sendDirectMessage(
        acct.ig_user_id,
        token,
        contact.ig_scoped_user_id,
        payload
      );

      const status = sendRes.ok ? 'executed' : sendRes.uncertain ? 'uncertain' : 'failed';
      this.recordAction(
        executionId,
        sessionId,
        accountId,
        contactId,
        node.node_key,
        'direct_message',
        idempotencyKey,
        'OK',
        status,
        { text, trackedUrl },
        sendRes.error?.message,
        sendRes.messageId
      );

      if (sendRes.ok) {
        this.db
          .prepare('UPDATE automations SET stats_sent = stats_sent + 1 WHERE id = ?')
          .run(automationId);
        this.inbox.recordMessage({
          accountId,
          contactId,
          direction: 'outbound',
          senderType: 'automation',
          messageType: node.node_type,
          body: trackedUrl ? `${text}\n${trackedUrl}` : text,
          externalId: sendRes.messageId || null,
          idempotencyKey,
          status: 'accepted',
        });
      }
      return { actionCount: sendRes.ok ? 1 : 0 };
    }

    return { actionCount: 0 };
  }

  private recordAction(
    executionId: number,
    sessionId: string,
    accountId: number,
    contactId: number,
    nodeKey: string,
    actionType: string,
    idempotencyKey: string | null,
    eligibilityResult: string,
    status: 'executed' | 'suppressed' | 'failed' | 'uncertain',
    payload: Record<string, unknown>,
    error?: string,
    externalMessageId?: string
  ): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO automation_actions
          (execution_id, session_id, account_id, contact_id, node_key, action_type,
           idempotency_key, eligibility_result, status, external_message_id, payload_json, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        executionId,
        sessionId,
        accountId,
        contactId,
        nodeKey,
        actionType,
        idempotencyKey,
        eligibilityResult,
        status,
        externalMessageId ?? null,
        JSON.stringify(payload),
        error ?? null
      );
  }

  /**
   * Local Test Flow simulator (never sends real Instagram messages).
   */
  simulateFlow(
    graph: FlowGraph,
    simulatedEvent: { text: string; eventType?: string }
  ): {
    validation: { ok: boolean; errors: string[] };
    matched: boolean;
    steps: Array<{ nodeId: string; type: string; label: string; previewText?: string }>;
  } {
    const validation = validateFlowGraph(graph);
    const trigger = graph.nodes.find((n) => n.category === 'trigger');
    if (!trigger) {
      return { validation, matched: false, steps: [] };
    }

    const match = matchKeywordRule(simulatedEvent.text, {
      keywords: (trigger.config.keywords as string[]) || [],
      matchMode: (trigger.config.matchMode as MatchMode) || 'contains',
      excludedKeywords: (trigger.config.excludedKeywords as string[]) || [],
      caseSensitive: Boolean(trigger.config.caseSensitive),
      normalizePunctuation: trigger.config.normalizePunctuation !== false,
    });

    if (!match.matched) {
      return { validation, matched: false, steps: [] };
    }

    const steps: Array<{ nodeId: string; type: string; label: string; previewText?: string }> = [];
    const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
    const queue = [trigger.id];
    const seen = new Set<string>();
    while (queue.length) {
      const id = queue.shift()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const n = nodeMap.get(id);
      if (!n) continue;
      const vars = (n.config.variations as string[] | undefined) || [];
      const previewText =
        (n.config.text as string | undefined) || vars[0] || undefined;
      steps.push({ nodeId: n.id, type: n.type, label: n.label, previewText });
      for (const e of graph.edges.filter((ed) => ed.source === id)) {
        queue.push(e.target);
      }
    }

    return { validation, matched: true, steps };
  }
}

function safeParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
