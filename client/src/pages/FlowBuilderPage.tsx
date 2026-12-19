import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  addEdge,
  useNodesState,
  useEdgesState,
  Connection,
  Node,
  Edge,
  BackgroundVariant,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Play, Save, Rocket, CheckCircle2, AlertTriangle, Plus, Trash2 } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api } from '../lib/api';
import { PhonePreview } from '../components/PhonePreview';
import { Badge, Button, Card, Input, Select, Textarea } from '../components/ui/Primitives';

const PALETTE: Array<{
  type: string;
  category: 'trigger' | 'message' | 'logic' | 'action' | 'timing';
  label: string;
  defaultConfig: Record<string, unknown>;
}> = [
  { type: 'comment_received', category: 'trigger', label: 'Comment Received', defaultConfig: { triggerType: 'comment', targetScope: 'all_reels', keywords: ['TRIM'], matchMode: 'whole_word' } },
  { type: 'dm_received', category: 'trigger', label: 'DM Received', defaultConfig: { triggerType: 'dm', keywords: ['PRICE'], matchMode: 'contains' } },
  { type: 'story_reply', category: 'trigger', label: 'Story Reply', defaultConfig: { triggerType: 'story_reply', keywords: [], matchMode: 'any_comment' } },
  { type: 'opening_private_reply', category: 'message', label: 'Opening Private Reply', defaultConfig: { text: 'Hey! Would you like the link?', buttonLabel: 'Yes, send link!' } },
  { type: 'public_comment_reply', category: 'message', label: 'Public Comment Reply', defaultConfig: { variations: ['Sent you a DM! 🤍'], requirePrivateReplySuccess: true } },
  { type: 'text_dm', category: 'message', label: 'Text DM', defaultConfig: { text: 'Here are the details ✨' } },
  { type: 'product_message', category: 'message', label: 'Product Link DM', defaultConfig: { text: 'Shop the SkinLuxe Trimmer:', websiteUrl: 'https://vilena.store/products/skinluxe-bikini-trimmer', buttonLabel: 'Shop Now' } },
  { type: 'contact_tag_condition', category: 'logic', label: 'Tag Condition', defaultConfig: { tag: 'Interested in SkinLuxe' } },
  { type: 'messaging_eligibility_condition', category: 'logic', label: 'Window Eligible?', defaultConfig: {} },
  { type: 'add_tag', category: 'action', label: 'Add Tag', defaultConfig: { tag: 'Requested product link' } },
  { type: 'open_human_support', category: 'action', label: 'Human Handoff', defaultConfig: {} },
  { type: 'wait_for_response', category: 'timing', label: 'Wait for Reply', defaultConfig: { timeoutHours: 24 } },
  { type: 'smart_delay', category: 'timing', label: 'Smart Delay', defaultConfig: { delayMinutes: 15 } },
];

export const FlowBuilderPage: React.FC = () => {
  const { resolvedAccountId, activeAccount, theme, toast } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const automationIdParam = searchParams.get('id');

  const [automationId, setAutomationId] = useState<number | undefined>(
    automationIdParam ? parseInt(automationIdParam, 10) : undefined
  );
  const [flowName, setFlowName] = useState('Visual Automation Flow');
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([
    {
      id: 'trigger_1',
      position: { x: 200, y: 40 },
      data: {
        label: 'Comment: TRIM',
        nodeType: 'comment_received',
        category: 'trigger',
        config: {
          triggerType: 'comment',
          targetScope: 'all_reels',
          keywords: ['TRIM'],
          matchMode: 'whole_word',
        },
      },
    },
    {
      id: 'msg_1',
      position: { x: 200, y: 180 },
      data: {
        label: 'Opening Private Reply',
        nodeType: 'opening_private_reply',
        category: 'message',
        config: {
          text: 'Hey! Would you like me to send you the SkinLuxe Trimmer link?',
          buttonLabel: 'Yes, send link!',
        },
      },
    },
  ]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([
    { id: 'e_t1_m1', source: 'trigger_1', target: 'msg_1' },
  ]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>('trigger_1');
  const [simInput, setSimInput] = useState('TRIM');
  const [simResult, setSimResult] = useState<{
    validation: { ok: boolean; errors: string[] };
    matched: boolean;
    steps: Array<{ nodeId: string; label: string; previewText?: string }>;
  } | null>(null);
  const [showPreview, setShowPreview] = useState(false);

  useEffect(() => {
    if (!automationIdParam || !resolvedAccountId) return;
    api
      .get<{
        id: number;
        name: string;
        draftGraph: {
          nodes: Array<{
            id: string;
            type: string;
            category: string;
            label: string;
            position: { x: number; y: number };
            config: Record<string, unknown>;
          }>;
          edges: Array<{ id: string; source: string; target: string; label?: string }>;
        };
      }>(`/api/automations/${automationIdParam}`, resolvedAccountId)
      .then((res) => {
        setAutomationId(res.id);
        setFlowName(res.name);
        if (res.draftGraph?.nodes?.length) {
          setNodes(
            res.draftGraph.nodes.map((n) => ({
              id: n.id,
              position: n.position || { x: 180, y: 80 },
              data: {
                label: n.label || n.type,
                nodeType: n.type,
                category: n.category,
                config: n.config || {},
              },
            }))
          );
          setEdges(
            (res.draftGraph.edges || []).map((e) => ({
              id: e.id,
              source: e.source,
              target: e.target,
              label: e.label,
            }))
          );
        }
      })
      .catch(() => {});
  }, [automationIdParam, resolvedAccountId, setEdges, setNodes]);

  const onConnect = useCallback(
    (params: Connection) => setEdges((eds) => addEdge(params, eds)),
    [setEdges]
  );

  const exportGraph = () => ({
    nodes: nodes.map((n) => ({
      id: n.id,
      type: String(n.data.nodeType || 'text_dm'),
      category: (n.data.category as 'trigger' | 'message' | 'logic' | 'action' | 'timing') || 'message',
      label: String(n.data.label || ''),
      position: n.position,
      config: (n.data.config as Record<string, unknown>) || {},
    })),
    edges: edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      label: typeof e.label === 'string' ? e.label : undefined,
    })),
  });

  const addPaletteNode = (tpl: (typeof PALETTE)[number]) => {
    const id = `${tpl.type}_${Date.now().toString(36)}`;
    const newNode: Node = {
      id,
      position: { x: 160 + (nodes.length % 3) * 60, y: 80 + nodes.length * 80 },
      data: {
        label: tpl.label,
        nodeType: tpl.type,
        category: tpl.category,
        config: { ...tpl.defaultConfig },
      },
    };
    setNodes((nds) => [...nds, newNode]);
    setSelectedNodeId(id);
  };

  const selectedNode = nodes.find((n) => n.id === selectedNodeId) || null;

  const updateSelectedNode = (patch: { label?: string; config?: Record<string, unknown> }) => {
    if (!selectedNode) return;
    setNodes((nds) =>
      nds.map((n) =>
        n.id === selectedNode.id
          ? {
              ...n,
              data: {
                ...n.data,
                ...(patch.label !== undefined ? { label: patch.label } : {}),
                ...(patch.config !== undefined ? { config: patch.config } : {}),
              },
            }
          : n
      )
    );
  };

  const saveDraft = async (): Promise<number | undefined> => {
    if (!resolvedAccountId) {
      toast('Select an Instagram account first', 'error');
      return undefined;
    }
    const graph = exportGraph();
    const res = await api.post<{ ok: boolean; automation: { id: number } }>(
      '/api/automations',
      {
        id: automationId,
        name: flowName,
        triggerType:
          String(graph.nodes.find((n) => n.category === 'trigger')?.config.triggerType || 'comment'),
        graph,
      },
      resolvedAccountId
    );
    setAutomationId(res.automation.id);
    setSearchParams({ id: String(res.automation.id) });
    toast('Flow draft saved', 'success');
    return res.automation.id;
  };

  const publishFlow = async () => {
    if (!resolvedAccountId) return;
    const savedId = await saveDraft();
    if (!savedId) return;
    try {
      const res = await api.post<{ ok: boolean; errors?: string[] }>(
        `/api/automations/${savedId}/publish`,
        {},
        resolvedAccountId
      );
      if (!res.ok) {
        toast(res.errors?.join(' · ') || 'Validation failed', 'error');
        return;
      }
      toast('Published new immutable automation version!', 'success');
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  const runSimulation = async () => {
    const res = await api.post<{
      validation: { ok: boolean; errors: string[] };
      matched: boolean;
      steps: Array<{ nodeId: string; label: string; previewText?: string }>;
    }>('/api/automations/simulate', {
      graph: exportGraph(),
      event: { text: simInput },
    });
    setSimResult(res);
  };

  return (
    <div className="flex h-[calc(100vh-112px)] flex-col gap-3">
      {/* Top toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border bg-surface px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <Input
            className="w-64 h-8"
            value={flowName}
            onChange={(e) => setFlowName(e.target.value)}
          />
          {automationId && <Badge tone="neutral">ID #{automationId}</Badge>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => setShowPreview((p) => !p)}>
            {showPreview ? 'Properties' : 'Phone Preview'}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void runSimulation()}>
            <Play className="h-3.5 w-3.5" />
            Test Flow
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void saveDraft()}>
            <Save className="h-3.5 w-3.5" />
            Save Draft
          </Button>
          <Button size="sm" variant="primary" onClick={() => void publishFlow()}>
            <Rocket className="h-3.5 w-3.5" />
            Publish Live
          </Button>
        </div>
      </div>

      {/* Main 3-pane flow editor */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-12">
        {/* Left Node Palette */}
        <Card className="lg:col-span-2 overflow-y-auto p-3 space-y-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
            Add Nodes
          </div>
          {(['trigger', 'message', 'logic', 'action', 'timing'] as const).map((cat) => (
            <div key={cat} className="space-y-1">
              <div className="text-[10px] font-semibold uppercase text-muted">{cat}</div>
              {PALETTE.filter((p) => p.category === cat).map((tpl) => (
                <button
                  key={tpl.type}
                  onClick={() => addPaletteNode(tpl)}
                  className="flex w-full items-center justify-between rounded-[6px] border border-border bg-surface2/50 px-2 py-1.5 text-left text-[12px] text-text hover:border-accent"
                >
                  <span className="truncate">{tpl.label}</span>
                  <Plus className="h-3 w-3 shrink-0 text-muted" />
                </button>
              ))}
            </div>
          ))}
        </Card>

        {/* Center React Flow Canvas */}
        <Card className="lg:col-span-7 overflow-hidden h-[560px] lg:h-full">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeClick={(_e, node) => setSelectedNodeId(node.id)}
            colorMode={theme}
            snapToGrid
            snapGrid={[16, 16]}
            fitView
          >
            <Background variant={BackgroundVariant.Dots} gap={16} size={1} />
            <Controls />
            <MiniMap />
          </ReactFlow>
        </Card>

        {/* Right Properties Inspector & Test Simulator */}
        <Card className="lg:col-span-3 overflow-y-auto p-4 space-y-4">
          {showPreview ? (
            <PhonePreview
              username={activeAccount?.username || 'myskinvilena'}
              sampleComment={simInput}
              openingDmText={String(
                (nodes.find((n) => n.data.nodeType === 'opening_private_reply')?.data.config as Record<string, unknown> | undefined)?.text ||
                  ''
              )}
              openingButtonLabel={String(
                (nodes.find((n) => n.data.nodeType === 'opening_private_reply')?.data.config as Record<string, unknown> | undefined)?.buttonLabel || ''
              )}
              productMessageText={String(
                (nodes.find((n) => n.data.nodeType === 'product_message')?.data.config as Record<string, unknown> | undefined)?.text || ''
              )}
            />
          ) : selectedNode ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold text-text">Node Properties</span>
                <button
                  onClick={() => {
                    setNodes((nds) => nds.filter((n) => n.id !== selectedNode.id));
                    setEdges((eds) =>
                      eds.filter((e) => e.source !== selectedNode.id && e.target !== selectedNode.id)
                    );
                    setSelectedNodeId(null);
                  }}
                  className="text-muted hover:text-error"
                  title="Delete node"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
              <Badge tone="accent">{String(selectedNode.data.nodeType)}</Badge>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-text2">Label</label>
                <Input
                  value={String(selectedNode.data.label || '')}
                  onChange={(e) => updateSelectedNode({ label: e.target.value })}
                />
              </div>

              {selectedNode.data.category === 'trigger' && (
                <>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-text2">
                      Keywords (comma separated)
                    </label>
                    <Input
                      value={
                        Array.isArray((selectedNode.data.config as Record<string, unknown>)?.keywords)
                          ? ((selectedNode.data.config as Record<string, unknown>).keywords as string[]).join(', ')
                          : ''
                      }
                      onChange={(e) =>
                        updateSelectedNode({
                          config: {
                            ...(selectedNode.data.config as Record<string, unknown>),
                            keywords: e.target.value
                              .split(',')
                              .map((s) => s.trim())
                              .filter(Boolean),
                          },
                        })
                      }
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-text2">Match Mode</label>
                    <Select
                      className="w-full"
                      value={String((selectedNode.data.config as Record<string, unknown>)?.matchMode || 'contains')}
                      onChange={(e) =>
                        updateSelectedNode({
                          config: {
                            ...(selectedNode.data.config as Record<string, unknown>),
                            matchMode: e.target.value,
                          },
                        })
                      }
                    >
                      <option value="whole_word">Whole Word</option>
                      <option value="contains">Contains</option>
                      <option value="exact">Exact</option>
                      <option value="any_comment">Any</option>
                    </Select>
                  </div>
                </>
              )}

              {(selectedNode.data.config as Record<string, unknown>)?.text !== undefined && (
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-text2">Message Text</label>
                  <Textarea
                    rows={4}
                    value={String((selectedNode.data.config as Record<string, unknown>).text || '')}
                    onChange={(e) =>
                      updateSelectedNode({
                        config: {
                          ...(selectedNode.data.config as Record<string, unknown>),
                          text: e.target.value,
                        },
                      })
                    }
                  />
                </div>
              )}

              {(selectedNode.data.config as Record<string, unknown>)?.websiteUrl !== undefined && (
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-text2">Website URL</label>
                  <Input
                    value={String((selectedNode.data.config as Record<string, unknown>).websiteUrl || '')}
                    onChange={(e) =>
                      updateSelectedNode({
                        config: {
                          ...(selectedNode.data.config as Record<string, unknown>),
                          websiteUrl: e.target.value,
                        },
                      })
                    }
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="text-[12px] text-muted">Click any node on the canvas to edit its properties.</div>
          )}

          {/* Local Simulator */}
          <div className="border-t border-border pt-3 space-y-2">
            <div className="text-[12px] font-semibold text-text">Simulate Inbound Event</div>
            <div className="flex gap-1.5">
              <Input
                value={simInput}
                onChange={(e) => setSimInput(e.target.value)}
                placeholder="Simulated comment or DM"
              />
              <Button size="sm" variant="secondary" onClick={() => void runSimulation()}>
                Run
              </Button>
            </div>
            {simResult && (
              <div className="rounded-[8px] border border-border bg-surface2/60 p-2.5 text-[11px] space-y-1.5">
                {!simResult.validation.ok ? (
                  <div className="text-error flex items-start gap-1">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span>{simResult.validation.errors.join(' · ')}</span>
                  </div>
                ) : (
                  <div className="text-success flex items-center gap-1 font-medium">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Graph valid · {simResult.matched ? 'Trigger matched!' : 'No trigger match'}
                  </div>
                )}
                {simResult.steps.map((st) => (
                  <div key={st.nodeId} className="rounded bg-surface px-2 py-1 border border-border">
                    <span className="font-medium text-text">{st.label}</span>
                    {st.previewText && <div className="text-muted truncate">{st.previewText}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
};
