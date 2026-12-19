import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Sparkles, Plus, Trash2, AlertTriangle, CheckCircle2, Pause, Play, Undo2 } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api } from '../lib/api';
import { Badge, Button, Card, Input, Select, Textarea } from '../components/ui/Primitives';

interface BlockDraft {
  id: string;
  startTime: string;
  intervalMins: number;
  jitterMinutes: number;
  sources: Array<{ folderId: string; count: number }>;
}

interface PreviewResult {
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
}

export const SmartSchedulePage: React.FC = () => {
  const { resolvedAccountId, activeAccount, toast } = useApp();
  const qc = useQueryClient();

  const today = new Date().toISOString().slice(0, 10);
  const [startDate, setStartDate] = useState(today);
  const [days, setDays] = useState(30);
  const [timezone, setTimezone] = useState(activeAccount?.timezone || 'Asia/Kolkata');
  const [selectionMode, setSelectionMode] = useState('once_before_repeat');
  const [cooldownDays, setCooldownDays] = useState(0);
  const [allowRepetition, setAllowRepetition] = useState(false);
  const [captions, setCaptions] = useState('');
  const [hashtags, setHashtags] = useState('');
  const [automationMode, setAutomationMode] = useState('existing');
  const [automationId, setAutomationId] = useState<string>('');
  const [blocks, setBlocks] = useState<BlockDraft[]>([
    { id: 'morning', startTime: '05:30', intervalMins: 2, jitterMinutes: 0, sources: [{ folderId: '', count: 10 }] },
    { id: 'evening', startTime: '22:30', intervalMins: 2, jitterMinutes: 0, sources: [{ folderId: '', count: 10 }] },
  ]);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() => `sched_${Date.now()}`);
  const [submitting, setSubmitting] = useState(false);

  const foldersQuery = useQuery({
    queryKey: ['folders', resolvedAccountId],
    enabled: Boolean(resolvedAccountId),
    queryFn: () => api.get<Array<Record<string, unknown>>>('/api/folders', resolvedAccountId!),
  });

  const automationsQuery = useQuery({
    queryKey: ['automations', resolvedAccountId],
    enabled: Boolean(resolvedAccountId),
    queryFn: () => api.get<Array<Record<string, unknown>>>('/api/automations', resolvedAccountId!),
  });

  const batchesQuery = useQuery({
    queryKey: ['schedule-batches', resolvedAccountId],
    enabled: Boolean(resolvedAccountId),
    queryFn: () => api.get<Array<Record<string, unknown>>>('/api/schedule-batches', resolvedAccountId!),
  });

  const folders = foldersQuery.data || [];
  const automations = automationsQuery.data || [];
  const batches = batchesQuery.data || [];

  const applyVilenaPreset = () => {
    setDays(30);
    setTimezone('Asia/Kolkata');
    setSelectionMode('once_before_repeat');
    setAllowRepetition(false);
    const firstFolder = folders[0] ? String(folders[0].id) : '';
    setBlocks([
      { id: 'morning', startTime: '05:30', intervalMins: 2, jitterMinutes: 0, sources: [{ folderId: firstFolder, count: 10 }] },
      { id: 'evening', startTime: '22:30', intervalMins: 2, jitterMinutes: 0, sources: [{ folderId: firstFolder, count: 10 }] },
    ]);
    toast('Loaded Vilena 20/day (05:30 & 22:30 IST · 30d) preset', 'info');
  };

  const buildPayload = (overrideRepetition?: boolean) => ({
    startDate,
    days,
    timezone,
    selectionMode,
    cooldownDays,
    allowRepetition: overrideRepetition ?? allowRepetition,
    captions,
    hashtags,
    automationMode,
    automationId: automationId ? parseInt(automationId, 10) : null,
    blocks: blocks.map((b) => ({
      startTime: b.startTime,
      intervalMins: b.intervalMins,
      jitterMinutes: b.jitterMinutes,
      sources: b.sources.filter((s) => s.folderId && s.count > 0),
    })),
    idempotencyKey,
  });

  const runPreview = async (overrideRepetition?: boolean) => {
    if (!resolvedAccountId) {
      toast('Select an Instagram account first', 'error');
      return;
    }
    try {
      const res = await api.post<PreviewResult>(
        '/api/smart-schedule/preview',
        buildPayload(overrideRepetition),
        resolvedAccountId
      );
      setPreview(res);
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  const commitSchedule = async (overrideRepetition?: boolean) => {
    if (!resolvedAccountId) return;
    setSubmitting(true);
    try {
      const res = await api.post<PreviewResult & { batchId?: string; created?: number }>(
        '/api/smart-schedule',
        buildPayload(overrideRepetition),
        resolvedAccountId
      );
      setPreview(res);
      if (res.ok) {
        toast(`Scheduled ${res.created || res.summary.plannedCount} Reels atomically`, 'success');
        setIdempotencyKey(`sched_${Date.now()}`);
        void qc.invalidateQueries({ queryKey: ['schedule-batches'] });
        void qc.invalidateQueries({ queryKey: ['queue'] });
      }
    } catch (err) {
      const apiErr = err as { payload?: PreviewResult; message: string };
      if (apiErr.payload) setPreview(apiErr.payload);
      toast(apiErr.message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const pauseBatch = async (batchId: string, paused: boolean) => {
    if (!resolvedAccountId) return;
    await api.post(`/api/schedule-batches/${batchId}/pause`, { paused }, resolvedAccountId);
    toast(paused ? 'Schedule batch paused' : 'Schedule batch resumed', 'info');
    void qc.invalidateQueries({ queryKey: ['schedule-batches'] });
  };

  const undoBatch = async (batchId: string) => {
    if (!resolvedAccountId) return;
    await api.delete(`/api/schedule-batches/${batchId}`, resolvedAccountId);
    toast('Schedule batch undone & pending posts removed', 'info');
    void qc.invalidateQueries({ queryKey: ['schedule-batches'] });
    void qc.invalidateQueries({ queryKey: ['queue'] });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[20px] font-semibold text-text">Smart Schedule Engine</h2>
          <p className="text-[13px] text-text2">
            High-volume Reel scheduling with cross-block deduplication, timezone safety, and automatic campaign binding.
          </p>
        </div>
        <Button variant="secondary" onClick={applyVilenaPreset}>
          <Sparkles className="h-4 w-4 text-accent" />
          Load Vilena 20/day Preset (05:30 &amp; 22:30 IST)
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        {/* Left 2 columns: Configuration */}
        <div className="space-y-4 xl:col-span-2">
          <Card className="p-5 space-y-4">
            <h3 className="text-[14px] font-semibold text-text">1. Schedule Window &amp; Video Selection</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-text2">Start Date</label>
                <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-text2">Duration (Days)</label>
                <Input
                  type="number"
                  min={1}
                  max={365}
                  value={days}
                  onChange={(e) => setDays(parseInt(e.target.value, 10) || 1)}
                />
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-text2">Account Timezone</label>
                <Select value={timezone} onChange={(e) => setTimezone(e.target.value)} className="w-full">
                  <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
                  <option value="America/New_York">America/New_York</option>
                  <option value="America/Los_Angeles">America/Los_Angeles</option>
                  <option value="Europe/London">Europe/London</option>
                  <option value="UTC">UTC</option>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-text2">
                  Video Selection Mode
                </label>
                <Select
                  value={selectionMode}
                  onChange={(e) => setSelectionMode(e.target.value)}
                  className="w-full"
                >
                  <option value="once_before_repeat">Use every video once before repeating (Default)</option>
                  <option value="never_repeat">Never repeat videos</option>
                  <option value="least_recently_used">Least recently used</option>
                  <option value="least_frequently_used">Least frequently used</option>
                  <option value="sequential">Sequential order</option>
                  <option value="random">Random selection</option>
                  <option value="custom_order">Custom order</option>
                </Select>
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-text2">
                  Repeat Cooldown
                </label>
                <Select
                  value={String(cooldownDays)}
                  onChange={(e) => setCooldownDays(parseInt(e.target.value, 10))}
                  className="w-full"
                >
                  <option value="0">Allow reuse only after full pool exhausted</option>
                  <option value="-1">Never repeat</option>
                  <option value="7">7 days cooldown</option>
                  <option value="14">14 days cooldown</option>
                  <option value="30">30 days cooldown</option>
                  <option value="60">60 days cooldown</option>
                </Select>
              </div>
            </div>
          </Card>

          <Card className="p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-text">2. Daily Posting Blocks</h3>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  setBlocks((prev) => [
                    ...prev,
                    {
                      id: Math.random().toString(36).slice(2),
                      startTime: '14:00',
                      intervalMins: 2,
                      jitterMinutes: 0,
                      sources: [{ folderId: folders[0] ? String(folders[0].id) : '', count: 5 }],
                    },
                  ])
                }
              >
                <Plus className="h-3.5 w-3.5" />
                Add Block
              </Button>
            </div>

            {blocks.map((block, bi) => (
              <div key={block.id} className="rounded-[10px] border border-border bg-surface2/50 p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[13px] font-semibold text-text">Block {bi + 1}</span>
                  {blocks.length > 1 && (
                    <button
                      onClick={() => setBlocks((p) => p.filter((x) => x.id !== block.id))}
                      className="text-muted hover:text-error"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="mb-1 block text-[11px] text-muted">Start Time</label>
                    <Input
                      type="time"
                      value={block.startTime}
                      onChange={(e) =>
                        setBlocks((p) =>
                          p.map((b) => (b.id === block.id ? { ...b, startTime: e.target.value } : b))
                        )
                      }
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-muted">Interval (mins)</label>
                    <Input
                      type="number"
                      min={1}
                      value={block.intervalMins}
                      onChange={(e) =>
                        setBlocks((p) =>
                          p.map((b) =>
                            b.id === block.id
                              ? { ...b, intervalMins: parseInt(e.target.value, 10) || 2 }
                              : b
                          )
                        )
                      }
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-muted">Jitter (± mins)</label>
                    <Input
                      type="number"
                      min={0}
                      max={30}
                      value={block.jitterMinutes}
                      onChange={(e) =>
                        setBlocks((p) =>
                          p.map((b) =>
                            b.id === block.id
                              ? { ...b, jitterMinutes: parseInt(e.target.value, 10) || 0 }
                              : b
                          )
                        )
                      }
                    />
                  </div>
                </div>

                {block.sources.map((src, si) => (
                  <div key={si} className="flex items-center gap-2">
                    <Select
                      className="flex-1"
                      value={src.folderId}
                      onChange={(e) =>
                        setBlocks((p) =>
                          p.map((b) =>
                            b.id === block.id
                              ? {
                                  ...b,
                                  sources: b.sources.map((s, idx) =>
                                    idx === si ? { ...s, folderId: e.target.value } : s
                                  ),
                                }
                              : b
                          )
                        )
                      }
                    >
                      <option value="">— Select Media Folder —</option>
                      {folders.map((f) => (
                        <option key={String(f.id)} value={String(f.id)}>
                          {String(f.name)} ({String(f.videoCount || 0)} videos)
                        </option>
                      ))}
                    </Select>
                    <Input
                      type="number"
                      min={1}
                      className="w-24"
                      value={src.count}
                      onChange={(e) =>
                        setBlocks((p) =>
                          p.map((b) =>
                            b.id === block.id
                              ? {
                                  ...b,
                                  sources: b.sources.map((s, idx) =>
                                    idx === si
                                      ? { ...s, count: parseInt(e.target.value, 10) || 1 }
                                      : s
                                  ),
                                }
                              : b
                          )
                        )
                      }
                    />
                    <span className="text-[11px] text-muted">videos/day</span>
                  </div>
                ))}
              </div>
            ))}
          </Card>

          <Card className="p-5 space-y-3">
            <h3 className="text-[14px] font-semibold text-text">3. Captions &amp; Engagement Automation</h3>
            <div>
              <label className="mb-1 block text-[12px] font-medium text-text2">
                Caption Pool (separate variations with --- or blank lines)
              </label>
              <Textarea
                rows={4}
                value={captions}
                onChange={(e) => setCaptions(e.target.value)}
                placeholder={'Comment "TRIM" for the link ✨\n---\nComment "TRIM" to discover your favorite trimmer 💕'}
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-text2">Hashtags</label>
                <Input
                  value={hashtags}
                  onChange={(e) => setHashtags(e.target.value)}
                  placeholder="#vilena #skinluxe #reels"
                />
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-text2">
                  Engagement Automation
                </label>
                <Select
                  value={automationMode}
                  onChange={(e) => setAutomationMode(e.target.value)}
                  className="w-full"
                >
                  <option value="none">No automation</option>
                  <option value="existing">Attach existing automation to all Reels</option>
                  <option value="by_folder">Auto-assign by folder</option>
                  <option value="by_product">Auto-assign by product</option>
                  <option value="by_caption_keyword">Auto-assign by caption keyword</option>
                </Select>
              </div>
            </div>
            {automationMode === 'existing' && (
              <div>
                <label className="mb-1 block text-[12px] font-medium text-text2">
                  Select Automation Campaign
                </label>
                <Select
                  value={automationId}
                  onChange={(e) => setAutomationId(e.target.value)}
                  className="w-full"
                >
                  <option value="">— Select automation —</option>
                  {automations.map((a) => (
                    <option key={String(a.id)} value={String(a.id)}>
                      {String(a.name)} ({String(a.status)})
                    </option>
                  ))}
                </Select>
              </div>
            )}
          </Card>
        </div>

        {/* Right column: Summary, Preview & Actions */}
        <div className="space-y-4">
          <Card className="p-5 space-y-4">
            <h3 className="text-[15px] font-semibold text-text">Schedule Summary</h3>
            <div className="flex gap-2">
              <Button variant="secondary" className="flex-1" onClick={() => void runPreview()}>
                Preview Plan
              </Button>
              <Button
                variant="primary"
                className="flex-1"
                disabled={submitting}
                onClick={() => void commitSchedule()}
              >
                {submitting ? 'Creating…' : 'Create Schedule'}
              </Button>
            </div>

            {preview && (
              <div className="space-y-3 pt-2 border-t border-border">
                {preview.insufficientInventory && (
                  <div className="rounded-[10px] border border-warning/30 bg-warning/10 p-3 text-[12px] space-y-2">
                    <div className="flex items-start gap-2 font-semibold text-warning">
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>{preview.insufficientInventory.message}</span>
                    </div>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setAllowRepetition(true);
                          void runPreview(true);
                        }}
                      >
                        Allow Controlled Repetition
                      </Button>
                    </div>
                  </div>
                )}

                {preview.validationErrors?.length ? (
                  <div className="rounded-[8px] border border-error/30 bg-error/10 p-3 text-[12px] text-error">
                    {preview.validationErrors.join(' · ')}
                  </div>
                ) : null}

                {preview.ok && (
                  <div className="space-y-2 text-[12px]">
                    <div className="flex items-center gap-1.5 text-success font-medium">
                      <CheckCircle2 className="h-4 w-4" />
                      Plan validated &amp; ready
                    </div>
                    <div className="grid grid-cols-2 gap-2 tabular-nums">
                      <div className="rounded-[8px] bg-surface2 p-2">
                        <div className="text-muted">Total Posts</div>
                        <div className="text-[16px] font-semibold text-text">
                          {preview.summary.plannedCount}
                        </div>
                      </div>
                      <div className="rounded-[8px] bg-surface2 p-2">
                        <div className="text-muted">Unique Videos</div>
                        <div className="text-[16px] font-semibold text-text">
                          {preview.summary.uniqueVideosCount}
                        </div>
                      </div>
                      <div className="rounded-[8px] bg-surface2 p-2">
                        <div className="text-muted">First Slot</div>
                        <div className="font-medium text-text">
                          {preview.summary.firstSlotLocal}
                        </div>
                      </div>
                      <div className="rounded-[8px] bg-surface2 p-2">
                        <div className="text-muted">Last Slot</div>
                        <div className="font-medium text-text">
                          {preview.summary.lastSlotLocal}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {preview.warnings?.length > 0 && (
                  <div className="rounded-[8px] border border-warning/25 bg-warning/10 p-2.5 text-[11px] text-warning space-y-1">
                    {preview.warnings.map((w, i) => (
                      <div key={i}>• {w}</div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </Card>

          <Card className="p-5 space-y-3">
            <h3 className="text-[14px] font-semibold text-text">Recent Schedule Batches</h3>
            {batches.length === 0 ? (
              <div className="text-[12px] text-muted">No schedule batches yet.</div>
            ) : (
              <div className="space-y-2">
                {batches.slice(0, 6).map((b) => (
                  <div
                    key={String(b.id)}
                    className="rounded-[8px] border border-border bg-surface2/50 p-2.5 text-[12px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-text tabular-nums">
                        {String(b.total_created)} posts · {String(b.selection_mode)}
                      </span>
                      <Badge tone={b.status === 'active' ? 'success' : 'neutral'}>
                        {String(b.status)}
                      </Badge>
                    </div>
                    <div className="mt-1 text-[11px] text-muted tabular-nums">
                      {String(b.remaining_scheduled || 0)} remaining · {String(b.total_posted || 0)} posted
                    </div>
                    {b.status !== 'cancelled' && (
                      <div className="mt-2 flex gap-1.5">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => void pauseBatch(String(b.id), b.status === 'active')}
                        >
                          {b.status === 'active' ? (
                            <>
                              <Pause className="h-3 w-3" /> Pause
                            </>
                          ) : (
                            <>
                              <Play className="h-3 w-3" /> Resume
                            </>
                          )}
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() => void undoBatch(String(b.id))}
                        >
                          <Undo2 className="h-3 w-3" /> Undo
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
};
