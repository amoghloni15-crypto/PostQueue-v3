import { MatchMode } from './keywordMatcher';

export interface FlowNode {
  id: string;
  type: string;
  category: 'trigger' | 'message' | 'logic' | 'action' | 'timing';
  label: string;
  position: { x: number; y: number };
  config: Record<string, unknown>;
}

export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
  label?: string;
}

export interface FlowGraph {
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export interface QuickCommentWizardInput {
  accountId: number;
  name: string;
  targetScope:
    | 'all_posts'
    | 'all_reels'
    | 'specific_posts'
    | 'next_post'
    | 'future_posts'
    | 'schedule_batch'
    | 'product'
    | 'campaign';
  targetMediaIds?: string[];
  keywords: string[];
  matchMode: MatchMode;
  excludedKeywords?: string[];
  publicReplyEnabled: boolean;
  publicReplies: string[];
  publicReplyFallback?: string;
  publicReplyRotation?: 'random' | 'sequential';
  publicReplyDelaySec?: number;
  openingDmEnabled: boolean;
  openingDmText: string;
  openingButtonLabel: string;
  productId?: number | null;
  productLinkId?: number | null;
  productUrl?: string;
  productMessageText: string;
  websiteButtonLabel: string;
  followUpText?: string;
  followUpDelayMinutes?: number;
  applyTag?: string;
}

export function compileQuickWizardToGraph(w: QuickCommentWizardInput): FlowGraph {
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  let y = 40;
  const x = 220;

  const triggerId = 'trigger_1';
  nodes.push({
    id: triggerId,
    type: 'comment_received',
    category: 'trigger',
    label: `Comment: ${w.keywords.join(', ') || 'Any'}`,
    position: { x, y },
    config: {
      triggerType: 'comment',
      targetScope: w.targetScope,
      targetMediaIds: w.targetMediaIds || [],
      keywords: w.keywords,
      matchMode: w.matchMode,
      excludedKeywords: w.excludedKeywords || [],
      caseSensitive: false,
      normalizePunctuation: true,
    },
  });

  let prevId = triggerId;

  if (w.applyTag) {
    y += 130;
    const tagId = 'action_tag_1';
    nodes.push({
      id: tagId,
      type: 'add_tag',
      category: 'action',
      label: `Tag: ${w.applyTag}`,
      position: { x, y },
      config: { tag: w.applyTag },
    });
    edges.push({ id: `e_${prevId}_${tagId}`, source: prevId, target: tagId });
    prevId = tagId;
  }

  if (w.openingDmEnabled) {
    y += 140;
    const openId = 'msg_opening_dm';
    nodes.push({
      id: openId,
      type: 'opening_private_reply',
      category: 'message',
      label: 'Opening Private Reply',
      position: { x, y },
      config: {
        text: w.openingDmText,
        interactionType: 'quick_reply',
        buttonLabel: w.openingButtonLabel || 'Yes, send me the link!',
        buttonPayload: 'SEND_PRODUCT_LINK',
      },
    });
    edges.push({ id: `e_${prevId}_${openId}`, source: prevId, target: openId });
    prevId = openId;

    if (w.publicReplyEnabled && w.publicReplies.length) {
      const pubId = 'msg_public_reply';
      nodes.push({
        id: pubId,
        type: 'public_comment_reply',
        category: 'message',
        label: 'Public Comment Reply',
        position: { x: x + 320, y },
        config: {
          variations: w.publicReplies,
          rotation: w.publicReplyRotation || 'random',
          delaySeconds: w.publicReplyDelaySec || 0,
          requirePrivateReplySuccess: true,
          fallbackVariations: w.publicReplyFallback ? [w.publicReplyFallback] : [],
        },
      });
      edges.push({ id: `e_${prevId}_${pubId}`, source: prevId, target: pubId });
    }

    y += 140;
    const waitId = 'timing_wait_reply';
    nodes.push({
      id: waitId,
      type: 'wait_for_response',
      category: 'timing',
      label: 'Wait for Customer Tap/Reply',
      position: { x, y },
      config: { timeoutHours: 24 },
    });
    edges.push({ id: `e_${prevId}_${waitId}`, source: prevId, target: waitId });
    prevId = waitId;

    y += 140;
    const prodId = 'msg_product_link';
    nodes.push({
      id: prodId,
      type: 'product_message',
      category: 'message',
      label: 'Deliver Product Link',
      position: { x, y },
      config: {
        text: w.productMessageText,
        productId: w.productId ?? null,
        productLinkId: w.productLinkId ?? null,
        websiteUrl: w.productUrl || '',
        buttonLabel: w.websiteButtonLabel || 'Shop Now',
      },
    });
    edges.push({
      id: `e_${prevId}_${prodId}`,
      source: prevId,
      target: prodId,
      sourceHandle: 'replied',
      label: 'Tapped / Replied',
    });
    prevId = prodId;
  } else {
    // Direct single private reply with product link
    y += 140;
    const directId = 'msg_direct_product_reply';
    nodes.push({
      id: directId,
      type: 'opening_private_reply',
      category: 'message',
      label: 'Direct Private Reply + Link',
      position: { x, y },
      config: {
        text: w.productMessageText,
        interactionType: 'button_web_url',
        productId: w.productId ?? null,
        productLinkId: w.productLinkId ?? null,
        websiteUrl: w.productUrl || '',
        buttonLabel: w.websiteButtonLabel || 'Shop Now',
      },
    });
    edges.push({ id: `e_${prevId}_${directId}`, source: prevId, target: directId });
    prevId = directId;

    if (w.publicReplyEnabled && w.publicReplies.length) {
      const pubId = 'msg_public_reply';
      nodes.push({
        id: pubId,
        type: 'public_comment_reply',
        category: 'message',
        label: 'Public Comment Reply',
        position: { x: x + 320, y },
        config: {
          variations: w.publicReplies,
          rotation: w.publicReplyRotation || 'random',
          delaySeconds: w.publicReplyDelaySec || 0,
          requirePrivateReplySuccess: true,
          fallbackVariations: w.publicReplyFallback ? [w.publicReplyFallback] : [],
        },
      });
      edges.push({ id: `e_${prevId}_${pubId}`, source: prevId, target: pubId });
    }
  }

  if (w.followUpText && w.followUpText.trim()) {
    y += 140;
    const delayId = 'timing_followup_delay';
    nodes.push({
      id: delayId,
      type: 'smart_delay',
      category: 'timing',
      label: `Delay ${w.followUpDelayMinutes || 15}m`,
      position: { x, y },
      config: { delayMinutes: w.followUpDelayMinutes || 15 },
    });
    edges.push({ id: `e_${prevId}_${delayId}`, source: prevId, target: delayId });

    y += 130;
    const fuId = 'msg_followup';
    nodes.push({
      id: fuId,
      type: 'text_dm',
      category: 'message',
      label: 'Eligible Follow-up DM',
      position: { x, y },
      config: { text: w.followUpText.trim() },
    });
    edges.push({ id: `e_${delayId}_${fuId}`, source: delayId, target: fuId });
  }

  return { nodes, edges };
}

export function validateFlowGraph(graph: FlowGraph): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return { ok: false, errors: ['Flow graph must contain nodes and edges arrays'] };
  }

  const triggers = graph.nodes.filter((n) => n.category === 'trigger');
  if (triggers.length === 0) {
    errors.push('Flow must have at least one Trigger node.');
  }

  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const adj = new Map<string, string[]>();
  for (const e of graph.edges) {
    if (!nodeMap.has(e.source) || !nodeMap.has(e.target)) {
      errors.push(`Edge ${e.id} connects missing node(s).`);
      continue;
    }
    if (!adj.has(e.source)) adj.set(e.source, []);
    adj.get(e.source)!.push(e.target);
  }

  // BFS reachability from triggers
  const reachable = new Set<string>();
  const queue = triggers.map((t) => t.id);
  while (queue.length) {
    const cur = queue.shift()!;
    if (reachable.has(cur)) continue;
    reachable.add(cur);
    for (const next of adj.get(cur) || []) {
      if (!reachable.has(next)) queue.push(next);
    }
  }

  for (const n of graph.nodes) {
    if (!reachable.has(n.id)) {
      errors.push(`Node "${n.label || n.id}" is disconnected from any Trigger.`);
    }
    if (n.category === 'message') {
      if (n.type === 'public_comment_reply') {
        const vars = (n.config.variations as string[] | undefined) || [];
        if (!vars.some((v) => v && v.trim())) {
          errors.push(`Public reply node "${n.label || n.id}" needs at least one non-empty variation.`);
        }
      } else {
        const text = String(n.config.text || '').trim();
        if (!text && n.type !== 'image' && n.type !== 'video') {
          errors.push(`Message node "${n.label || n.id}" cannot have an empty message.`);
        }
      }
      if (n.config.websiteUrl) {
        try {
          const u = new URL(String(n.config.websiteUrl));
          if (!['http:', 'https:'].includes(u.protocol)) {
            errors.push(`Invalid URL protocol in node "${n.label || n.id}".`);
          }
        } catch {
          errors.push(`Invalid website URL in node "${n.label || n.id}".`);
        }
      }
    }
    if (n.type === 'smart_delay') {
      const mins = Number(n.config.delayMinutes || 0);
      if (mins < 0 || mins > 1440) {
        errors.push(`Delay in node "${n.label || n.id}" must be between 0 and 1440 minutes.`);
      }
    }
  }

  // Detect unbounded cycles (cycles without a wait/delay node)
  const visited = new Set<string>();
  const stack = new Set<string>();
  function dfsCycle(id: string, pathHasWait: boolean): boolean {
    visited.add(id);
    stack.add(id);
    const node = nodeMap.get(id);
    const isWait =
      node?.type === 'wait_for_response' ||
      node?.type === 'wait_for_button' ||
      node?.type === 'smart_delay';
    const nextWait = pathHasWait || isWait;
    for (const nxt of adj.get(id) || []) {
      if (stack.has(nxt) && !nextWait) {
        return true;
      }
      if (!visited.has(nxt) && dfsCycle(nxt, nextWait)) {
        return true;
      }
    }
    stack.delete(id);
    return false;
  }

  for (const t of triggers) {
    if (dfsCycle(t.id, false)) {
      errors.push('Flow contains an unbounded infinite cycle without a wait/delay gate.');
      break;
    }
  }

  return { ok: errors.length === 0, errors };
}
