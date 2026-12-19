import React, { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Send, Trash2, CalendarDays, Search, RefreshCw } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api } from '../lib/api';
import { Badge, Button, Card, EmptyState, Input, Modal } from '../components/ui/Primitives';

export const CalendarPage: React.FC = () => {
  const { resolvedAccountId, toast } = useApp();
  const qc = useQueryClient();
  const [view, setView] = useState<'month' | 'week' | 'list'>('month');
  const [monthCursor, setMonthCursor] = useState(() => new Date().toISOString().slice(0, 7)); // YYYY-MM
  const [selectedDay, setSelectedDay] = useState<string | null>(null);

  const queueQuery = useQuery({
    queryKey: ['queue', resolvedAccountId],
    enabled: Boolean(resolvedAccountId),
    queryFn: () => api.get<Array<Record<string, unknown>>>('/api/queue', resolvedAccountId!),
  });

  const posts = queueQuery.data || [];

  const postsByDate = useMemo(() => {
    const map = new Map<string, Array<Record<string, unknown>>>();
    for (const p of posts) {
      const d = String(p.scheduled_date || '');
      if (!d) continue;
      if (!map.has(d)) map.set(d, []);
      map.get(d)!.push(p);
    }
    return map;
  }, [posts]);

  const monthDays = useMemo(() => {
    const [y, m] = monthCursor.split('-').map(Number);
    const first = new Date(y, m - 1, 1);
    const daysInMonth = new Date(y, m, 0).getDate();
    const startWeekday = first.getDay();
    const cells: Array<{ dateStr: string | null; dayNum: number | null }> = [];
    for (let i = 0; i < startWeekday; i++) cells.push({ dateStr: null, dayNum: null });
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({
        dateStr: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
        dayNum: d,
      });
    }
    return cells;
  }, [monthCursor]);

  const shiftMonth = (delta: number) => {
    const [y, m] = monthCursor.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    setMonthCursor(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  };

  const postNow = async (id: string) => {
    try {
      const res = await api.post<{ ok: boolean; message?: string }>(`/api/post/${id}`);
      toast(res.message || 'Publishing started', 'success');
      void qc.invalidateQueries({ queryKey: ['queue'] });
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  const dayPosts = selectedDay ? postsByDate.get(selectedDay) || [] : [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => shiftMonth(-1)}>
            Prev
          </Button>
          <span className="min-w-[100px] text-center text-[15px] font-semibold text-text tabular-nums">
            {monthCursor}
          </span>
          <Button size="sm" variant="secondary" onClick={() => shiftMonth(1)}>
            Next
          </Button>
        </div>
        <div className="flex rounded-[8px] border border-border bg-surface2 p-0.5 text-[12px]">
          {(['month', 'list'] as const).map((v) => (
            <button
              key={v}
              onClick={() => setView(v)}
              className={`rounded-[6px] px-3 py-1 font-medium capitalize ${
                view === v ? 'bg-surface text-text shadow-sm' : 'text-text2'
              }`}
            >
              {v}
            </button>
          ))}
        </div>
      </div>

      {view === 'month' ? (
        <Card className="overflow-hidden">
          <div className="grid grid-cols-7 border-b border-border bg-surface2/60 text-center text-[11px] font-semibold uppercase text-muted py-2">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
              <div key={d}>{d}</div>
            ))}
          </div>
          <div className="grid grid-cols-7 divide-x divide-y divide-border">
            {monthDays.map((cell, idx) => {
              const items = cell.dateStr ? postsByDate.get(cell.dateStr) || [] : [];
              return (
                <div
                  key={idx}
                  onClick={() => cell.dateStr && setSelectedDay(cell.dateStr)}
                  className={`min-h-[104px] p-2 transition-colors ${
                    cell.dateStr ? 'cursor-pointer hover:bg-surface2/40' : 'bg-surface2/20'
                  }`}
                >
                  {cell.dayNum && (
                    <div className="mb-1 flex items-center justify-between">
                      <span className="text-[12px] font-semibold text-text tabular-nums">
                        {cell.dayNum}
                      </span>
                      {items.length > 0 && (
                        <Badge tone="accent">{items.length}</Badge>
                      )}
                    </div>
                  )}
                  <div className="space-y-1">
                    {items.slice(0, 2).map((p) => (
                      <div
                        key={String(p.id)}
                        className="truncate rounded-[4px] bg-accent-subtle px-1.5 py-0.5 text-[10px] font-medium text-accent tabular-nums"
                      >
                        {String(p.scheduled_time)} · {String(p.name)}
                      </div>
                    ))}
                    {items.length > 2 && (
                      <div className="text-[10px] font-medium text-muted">
                        +{items.length - 2} more
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      ) : (
        <Card className="divide-y divide-border">
          {posts.length === 0 ? (
            <div className="p-8 text-center text-[13px] text-muted">No posts in queue.</div>
          ) : (
            posts.slice(0, 100).map((p) => (
              <div key={String(p.id)} className="flex items-center justify-between gap-3 p-3.5">
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-medium text-text">{String(p.name)}</div>
                  <div className="text-[12px] text-text2 tabular-nums">
                    {String(p.scheduled_date || 'Unscheduled')} · {String(p.scheduled_time || '')} ({String(p.timezone || 'IST')})
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={p.status === 'posted' ? 'success' : p.status === 'failed' ? 'error' : 'accent'}>
                    {String(p.status)}
                  </Badge>
                  {p.status !== 'posted' && (
                    <Button size="sm" variant="secondary" onClick={() => void postNow(String(p.id))}>
                      <Send className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              </div>
            ))
          )}
        </Card>
      )}

      <Modal
        open={Boolean(selectedDay)}
        onOpenChange={(o) => !o && setSelectedDay(null)}
        title={`Scheduled Posts — ${selectedDay || ''}`}
        description={`${dayPosts.length} post(s) on this date`}
        maxWidthClass="max-w-xl"
      >
        {dayPosts.length === 0 ? (
          <div className="py-6 text-center text-[13px] text-muted">No posts on this day.</div>
        ) : (
          <div className="max-h-[420px] space-y-2 overflow-y-auto">
            {dayPosts.map((p) => (
              <div
                key={String(p.id)}
                className="flex items-center justify-between gap-3 rounded-[8px] border border-border bg-surface2/50 p-3"
              >
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-medium text-text">{String(p.name)}</div>
                  <div className="text-[11px] text-muted tabular-nums">
                    {String(p.scheduled_time)} · {String(p.timezone)} · {String(p.status)}
                  </div>
                  {Boolean(p.caption) && (
                    <div className="mt-1 truncate text-[12px] text-text2">{String(p.caption)}</div>
                  )}
                </div>
                {p.status !== 'posted' && Boolean(p.cloudinary_url) && (
                  <Button size="sm" variant="secondary" onClick={() => void postNow(String(p.id))}>
                    Post Now
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
};

export const QueuePage: React.FC = () => {
  const { resolvedAccountId, toast } = useApp();
  const qc = useQueryClient();
  const [statusTab, setStatusTab] = useState('all');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const [newStartDate, setNewStartDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [newStartTime, setNewStartTime] = useState('09:00');
  const [intervalMins, setIntervalMins] = useState(5);

  const queueQuery = useQuery({
    queryKey: ['queue', resolvedAccountId, statusTab, search],
    enabled: Boolean(resolvedAccountId),
    queryFn: () => {
      const qs = new URLSearchParams();
      if (statusTab !== 'all') qs.set('status', statusTab);
      if (search.trim()) qs.set('search', search.trim());
      return api.get<Array<Record<string, unknown>>>(`/api/queue?${qs.toString()}`, resolvedAccountId!);
    },
    refetchInterval: 15_000,
  });

  const items = queueQuery.data || [];

  const postNow = async (id: string) => {
    try {
      const res = await api.post<{ ok: boolean; message?: string }>(`/api/post/${id}`);
      toast(res.message || 'Publishing started', 'success');
      void qc.invalidateQueries({ queryKey: ['queue'] });
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  const deletePost = async (id: string) => {
    if (!resolvedAccountId) return;
    await api.delete(`/api/queue/${id}`, resolvedAccountId);
    toast('Post removed from queue', 'info');
    void qc.invalidateQueries({ queryKey: ['queue'] });
  };

  const bulkReschedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvedAccountId || !selectedIds.size) return;
    await api.post(
      '/api/queue/reschedule',
      {
        postIds: Array.from(selectedIds),
        startDate: newStartDate,
        startTime: newStartTime,
        intervalMins,
      },
      resolvedAccountId
    );
    toast(`Rescheduled ${selectedIds.size} post(s)`, 'success');
    setSelectedIds(new Set());
    setRescheduleOpen(false);
    void qc.invalidateQueries({ queryKey: ['queue'] });
  };

  const tabs = ['all', 'scheduled', 'publishing', 'posted', 'failed', 'paused', 'needs_review'];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1 rounded-[8px] border border-border bg-surface2 p-1 text-[12px]">
          {tabs.map((t) => (
            <button
              key={t}
              onClick={() => setStatusTab(t)}
              className={`rounded-[6px] px-2.5 py-1 font-medium capitalize ${
                statusTab === t ? 'bg-surface text-text shadow-sm' : 'text-text2'
              }`}
            >
              {t.replace('_', ' ')}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative w-56">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted" />
            <Input
              className="pl-8"
              placeholder="Filter queue…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          {selectedIds.size > 0 && (
            <Button size="sm" variant="primary" onClick={() => setRescheduleOpen(true)}>
              <RefreshCw className="h-3.5 w-3.5" />
              Reschedule ({selectedIds.size})
            </Button>
          )}
        </div>
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={<CalendarDays className="h-5 w-5" />}
          title="Publishing queue is empty"
          description="Use Smart Schedule or Media Library to add scheduled Reels."
        />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead className="border-b border-border bg-surface2/60 text-[11px] uppercase text-muted">
              <tr>
                <th className="p-3 w-8">
                  <input
                    type="checkbox"
                    checked={selectedIds.size > 0 && selectedIds.size === items.length}
                    onChange={(e) =>
                      setSelectedIds(
                        e.target.checked ? new Set(items.map((x) => String(x.id))) : new Set()
                      )
                    }
                  />
                </th>
                <th className="p-3">Video</th>
                <th className="p-3">Schedule</th>
                <th className="p-3">Caption</th>
                <th className="p-3">Automation</th>
                <th className="p-3">Status</th>
                <th className="p-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((item) => {
                const id = String(item.id);
                const status = String(item.status);
                const tone =
                  status === 'posted'
                    ? 'success'
                    : status === 'failed'
                    ? 'error'
                    : status === 'needs_review' || status === 'paused'
                    ? 'warning'
                    : 'accent';
                return (
                  <tr key={id} className="hover:bg-surface2/40">
                    <td className="p-3">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(id)}
                        onChange={() =>
                          setSelectedIds((prev) => {
                            const n = new Set(prev);
                            if (n.has(id)) n.delete(id);
                            else n.add(id);
                            return n;
                          })
                        }
                      />
                    </td>
                    <td className="p-3 font-medium text-text max-w-[190px] truncate">
                      {String(item.name)}
                    </td>
                    <td className="p-3 tabular-nums text-[12px] text-text2 whitespace-nowrap">
                      {item.scheduled_date ? `${String(item.scheduled_date)} ${String(item.scheduled_time)}` : 'Unscheduled'}
                    </td>
                    <td className="p-3 max-w-[220px] truncate text-[12px] text-text2">
                      {String(item.caption || '—')}
                    </td>
                    <td className="p-3">
                      {Boolean(item.automation_name) ? (
                        <Badge tone="accent">{String(item.automation_name)}</Badge>
                      ) : (
                        <span className="text-[12px] text-muted">—</span>
                      )}
                    </td>
                    <td className="p-3">
                      <Badge tone={tone}>{status}</Badge>
                      {Boolean(item.error) && (
                        <div className="mt-1 max-w-[180px] truncate text-[11px] text-error" title={String(item.error)}>
                          {String(item.error)}
                        </div>
                      )}
                    </td>
                    <td className="p-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        {Boolean(item.cloudinary_url) && !['posted', 'publishing'].includes(status) && (
                          <Button size="sm" variant="secondary" onClick={() => void postNow(id)}>
                            <Send className="h-3.5 w-3.5" />
                          </Button>
                        )}
                        {status !== 'publishing' && (
                          <Button size="sm" variant="danger" onClick={() => void deletePost(id)}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}

      <Modal open={rescheduleOpen} onOpenChange={setRescheduleOpen} title="Bulk Reschedule Posts">
        <form onSubmit={bulkReschedule} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[12px] text-text2">Start Date</label>
              <Input type="date" value={newStartDate} onChange={(e) => setNewStartDate(e.target.value)} required />
            </div>
            <div>
              <label className="mb-1 block text-[12px] text-text2">Start Time</label>
              <Input type="time" value={newStartTime} onChange={(e) => setNewStartTime(e.target.value)} required />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-[12px] text-text2">Interval (Minutes)</label>
            <Input
              type="number"
              min={1}
              value={intervalMins}
              onChange={(e) => setIntervalMins(parseInt(e.target.value, 10) || 2)}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setRescheduleOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              Reschedule Selected
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
