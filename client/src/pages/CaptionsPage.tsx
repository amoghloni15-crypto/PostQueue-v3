import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, Star, AlertTriangle, MessageSquareQuote } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api } from '../lib/api';
import { Badge, Button, Card, EmptyState, Input, Modal, Textarea } from '../components/ui/Primitives';

export const CaptionsPage: React.FC = () => {
  const { resolvedAccountId, toast } = useApp();
  const qc = useQueryClient();
  const [selectedPoolId, setSelectedPoolId] = useState<number | null>(null);
  const [newPoolOpen, setNewPoolOpen] = useState(false);
  const [poolName, setPoolName] = useState('');
  const [bulkText, setBulkText] = useState('');
  const [hashtags, setHashtags] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);

  const poolsQuery = useQuery({
    queryKey: ['caption-pools', resolvedAccountId],
    enabled: Boolean(resolvedAccountId),
    queryFn: () => api.get<Array<Record<string, unknown>>>('/api/caption-pools', resolvedAccountId!),
  });

  const pools = poolsQuery.data || [];
  const activePoolId = selectedPoolId || (pools[0] ? Number(pools[0].id) : null);

  const captionsQuery = useQuery({
    queryKey: ['captions', resolvedAccountId, activePoolId],
    enabled: Boolean(resolvedAccountId && activePoolId),
    queryFn: () =>
      api.get<Array<Record<string, unknown>>>(
        `/api/captions?poolId=${activePoolId}`,
        resolvedAccountId!
      ),
  });

  const createPool = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvedAccountId || !poolName.trim()) return;
    const res = await api.post<{ ok: boolean; pool: { id: number } }>(
      '/api/caption-pools',
      { name: poolName.trim() },
      resolvedAccountId
    );
    setSelectedPoolId(res.pool.id);
    setPoolName('');
    setNewPoolOpen(false);
    void qc.invalidateQueries({ queryKey: ['caption-pools'] });
  };

  const importCaptions = async () => {
    if (!resolvedAccountId || !activePoolId || !bulkText.trim()) return;
    const res = await api.post<{ ok: boolean; added: number; warnings: string[] }>(
      `/api/caption-pools/${activePoolId}/import`,
      { rawText: bulkText, hashtags },
      resolvedAccountId
    );
    setWarnings(res.warnings || []);
    setBulkText('');
    toast(`Imported ${res.added} caption(s)`, 'success');
    void qc.invalidateQueries({ queryKey: ['captions'] });
    void qc.invalidateQueries({ queryKey: ['caption-pools'] });
  };

  const toggleFav = async (c: Record<string, unknown>) => {
    if (!resolvedAccountId) return;
    await api.patch(`/api/captions/${c.id}`, { isFavorite: !c.is_favorite }, resolvedAccountId);
    void qc.invalidateQueries({ queryKey: ['captions'] });
  };

  const deleteCap = async (id: number) => {
    if (!resolvedAccountId) return;
    await api.delete(`/api/captions/${id}`, resolvedAccountId);
    void qc.invalidateQueries({ queryKey: ['captions'] });
  };

  const items = captionsQuery.data || [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[20px] font-semibold text-text">Caption Management</h2>
          <p className="text-[13px] text-text2">
            Organize rotating caption pools with dynamic variables and keyword-automation safety checks.
          </p>
        </div>
        <Button variant="primary" onClick={() => setNewPoolOpen(true)}>
          <Plus className="h-4 w-4" />
          New Caption Pool
        </Button>
      </div>

      <div className="flex flex-wrap gap-2">
        {pools.map((p) => (
          <button
            key={String(p.id)}
            onClick={() => setSelectedPoolId(Number(p.id))}
            className={`rounded-[8px] border px-3 py-1.5 text-[12px] font-medium ${
              activePoolId === Number(p.id)
                ? 'border-accent bg-accent-subtle text-accent'
                : 'border-border bg-surface text-text2 hover:bg-surface2'
            }`}
          >
            {String(p.name)} ({String(p.caption_count || 0)})
          </button>
        ))}
      </div>

      {warnings.length > 0 && (
        <div className="rounded-[10px] border border-warning/30 bg-warning/10 p-3 text-[12px] text-warning space-y-1">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4" />
            Keyword Automation Mismatch Warning
          </div>
          {warnings.map((w, i) => (
            <div key={i}>{w}</div>
          ))}
        </div>
      )}

      {!activePoolId ? (
        <EmptyState
          icon={<MessageSquareQuote className="h-5 w-5" />}
          title="No caption pools yet"
          description="Create your first caption pool (e.g. SkinLuxe TRIM Captions) to bulk import variations."
          action={
            <Button variant="primary" onClick={() => setNewPoolOpen(true)}>
              Create Caption Pool
            </Button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <Card className="p-5 space-y-3">
            <h3 className="text-[14px] font-semibold text-text">Bulk Import Captions</h3>
            <div className="flex flex-wrap gap-1">
              {['{{product_name}}', '{{brand_name}}', '{{keyword}}', '{{discount_code}}'].map((v) => (
                <Badge key={v} tone="neutral">
                  {v}
                </Badge>
              ))}
            </div>
            <Textarea
              rows={7}
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              placeholder={'Comment "TRIM" for the link ✨\n---\nComment "TRIM" to discover your favorite trimmer 💕\n---\nComment "TRIM" and check your inbox 🤍'}
            />
            <Input
              value={hashtags}
              onChange={(e) => setHashtags(e.target.value)}
              placeholder="Default hashtags (optional)"
            />
            <Button variant="primary" className="w-full" onClick={() => void importCaptions()}>
              Import Variations
            </Button>
          </Card>

          <Card className="p-5 lg:col-span-2 space-y-3">
            <h3 className="text-[14px] font-semibold text-text">
              Pool Captions ({items.length})
            </h3>
            {items.length === 0 ? (
              <div className="py-8 text-center text-[13px] text-muted">
                No captions in this pool yet. Paste variations on the left separated by ---.
              </div>
            ) : (
              <div className="space-y-2">
                {items.map((c) => (
                  <div
                    key={String(c.id)}
                    className="flex items-start justify-between gap-3 rounded-[8px] border border-border bg-surface2/50 p-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="whitespace-pre-wrap text-[13px] text-text">{String(c.body)}</div>
                      {Boolean(c.hashtags) && (
                        <div className="mt-1 text-[11px] text-accent">{String(c.hashtags)}</div>
                      )}
                      <div className="mt-1 text-[11px] text-muted tabular-nums">
                        Used {String(c.usage_count || 0)} time(s)
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => void toggleFav(c)}
                        className="rounded p-1 text-muted hover:text-warning"
                      >
                        <Star
                          className={`h-4 w-4 ${c.is_favorite ? 'fill-yellow-400 text-yellow-400' : ''}`}
                        />
                      </button>
                      <button
                        onClick={() => void deleteCap(Number(c.id))}
                        className="rounded p-1 text-muted hover:text-error"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      <Modal open={newPoolOpen} onOpenChange={setNewPoolOpen} title="Create Caption Pool">
        <form onSubmit={createPool} className="space-y-3">
          <Input
            value={poolName}
            onChange={(e) => setPoolName(e.target.value)}
            placeholder="SkinLuxe TRIM Captions"
            required
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setNewPoolOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              Create Pool
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
