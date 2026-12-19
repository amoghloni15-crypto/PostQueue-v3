import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, CheckCheck, RefreshCw, ShieldCheck, Activity, Server } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api } from '../lib/api';
import { Badge, Button, Card, EmptyState, Input } from '../components/ui/Primitives';

export const NotificationsPage: React.FC = () => {
  const qc = useQueryClient();
  const notifQuery = useQuery({
    queryKey: ['notifications-all'],
    queryFn: () =>
      api.get<{ items: Array<Record<string, unknown>>; unreadCount: number }>(
        '/api/notifications'
      ),
  });

  const items = notifQuery.data?.items || [];

  const markAllRead = async () => {
    await api.post('/api/notifications/read-all');
    void qc.invalidateQueries({ queryKey: ['notifications-all'] });
    void qc.invalidateQueries({ queryKey: ['notifications-count'] });
  };

  return (
    <div className="space-y-4 max-w-4xl">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-[20px] font-semibold text-text">Notifications</h2>
          <p className="text-[13px] text-text2">
            Grouped operational alerts for token expiry, publishing, webhooks, and human handoffs.
          </p>
        </div>
        <Button variant="secondary" onClick={() => void markAllRead()}>
          <CheckCheck className="h-4 w-4" />
          Mark All Read
        </Button>
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={<Bell className="h-5 w-5" />}
          title="All caught up"
          description="No unread notifications right now."
        />
      ) : (
        <div className="space-y-2">
          {items.map((n) => (
            <Card key={String(n.id)} className="flex items-start justify-between gap-3 p-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Badge
                    tone={
                      n.severity === 'error'
                        ? 'error'
                        : n.severity === 'warning'
                        ? 'warning'
                        : n.severity === 'success'
                        ? 'success'
                        : 'accent'
                    }
                  >
                    {String(n.category)}
                  </Badge>
                  <span className="text-[14px] font-semibold text-text">{String(n.title)}</span>
                  {!n.is_read && <Badge tone="accent">Unread</Badge>}
                </div>
                <p className="text-[13px] text-text2">{String(n.body)}</p>
                <div className="text-[11px] text-muted tabular-nums">
                  {String(n.created_at).slice(0, 19)}
                </div>
              </div>
              {!n.is_read && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    void api.post(`/api/notifications/${n.id}/read`).then(() => {
                      void qc.invalidateQueries({ queryKey: ['notifications-all'] });
                      void qc.invalidateQueries({ queryKey: ['notifications-count'] });
                    });
                  }}
                >
                  Mark read
                </Button>
              )}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
};

export const ActivityLogsPage: React.FC = () => {
  const { activeAccountId, toast } = useApp();
  const qc = useQueryClient();
  const [tab, setTab] = useState<'activity' | 'webhooks'>('activity');

  const logsQuery = useQuery({
    queryKey: ['activity-logs', activeAccountId],
    queryFn: () =>
      api.get<Array<Record<string, unknown>>>(`/api/logs?limit=200&accountId=${activeAccountId}`),
  });

  const webhooksQuery = useQuery({
    queryKey: ['webhook-events'],
    enabled: tab === 'webhooks',
    queryFn: () => api.get<Array<Record<string, unknown>>>('/api/webhook-events'),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex rounded-[8px] border border-border bg-surface2 p-1 text-[12px]">
          <button
            onClick={() => setTab('activity')}
            className={`rounded-[6px] px-3 py-1 font-medium ${
              tab === 'activity' ? 'bg-surface text-text shadow-sm' : 'text-text2'
            }`}
          >
            Activity Logs
          </button>
          <button
            onClick={() => setTab('webhooks')}
            className={`rounded-[6px] px-3 py-1 font-medium ${
              tab === 'webhooks' ? 'bg-surface text-text shadow-sm' : 'text-text2'
            }`}
          >
            Webhook Events &amp; DLQ
          </button>
        </div>
      </div>

      {tab === 'activity' ? (
        <Card className="divide-y divide-border">
          {(logsQuery.data || []).length === 0 ? (
            <div className="p-8 text-center text-[13px] text-muted">No activity logs yet.</div>
          ) : (
            (logsQuery.data || []).map((log) => (
              <div key={String(log.id)} className="flex items-start justify-between gap-3 p-3 text-[12px]">
                <div className="flex items-start gap-2.5 min-w-0">
                  <Badge
                    tone={
                      log.level === 'error' ? 'error' : log.level === 'warn' ? 'warning' : 'neutral'
                    }
                  >
                    {String(log.level)}
                  </Badge>
                  <span className="text-text break-words">{String(log.message)}</span>
                </div>
                <span className="shrink-0 text-[11px] text-muted tabular-nums">
                  {String(log.created_at).slice(0, 19)}
                </span>
              </div>
            ))
          )}
        </Card>
      ) : (
        <Card className="divide-y divide-border">
          {(webhooksQuery.data || []).length === 0 ? (
            <div className="p-8 text-center text-[13px] text-muted">No webhook events received yet.</div>
          ) : (
            (webhooksQuery.data || []).map((ev) => (
              <div key={String(ev.id)} className="flex items-center justify-between gap-3 p-3 text-[12px]">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Badge tone={ev.status === 'processed' ? 'success' : ev.status === 'dead_letter' ? 'error' : 'warning'}>
                      {String(ev.status)}
                    </Badge>
                    <span className="font-medium text-text">{String(ev.field)}</span>
                    <span className="font-mono text-[11px] text-muted">{String(ev.event_key)}</span>
                  </div>
                  {Boolean(ev.error) && (
                    <div className="mt-1 text-[11px] text-error">{String(ev.error)}</div>
                  )}
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    void api.post(`/api/webhook-events/${ev.id}/replay`).then(() => {
                      toast('Event replayed', 'info');
                      void qc.invalidateQueries({ queryKey: ['webhook-events'] });
                    });
                  }}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Replay
                </Button>
              </div>
            ))
          )}
        </Card>
      )}
    </div>
  );
};

export const SettingsPage: React.FC = () => {
  const { theme, toggleTheme, toast } = useApp();
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');

  const healthQuery = useQuery({
    queryKey: ['system-health'],
    queryFn: () => api.get<Record<string, unknown>>('/api/health'),
  });

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/api/auth/change-password', {
        currentPassword: curPw,
        newPassword: newPw,
      });
      setCurPw('');
      setNewPw('');
      toast('Password updated successfully', 'success');
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  const h = healthQuery.data;

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 max-w-5xl">
      <Card className="p-5 space-y-4">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-accent" />
          <h3 className="text-[15px] font-semibold text-text">Application Security</h3>
        </div>
        <form onSubmit={changePassword} className="space-y-3">
          <div>
            <label className="mb-1 block text-[12px] text-text2">Current Password</label>
            <Input
              type="password"
              value={curPw}
              onChange={(e) => setCurPw(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="mb-1 block text-[12px] text-text2">New Password (min 8 chars)</label>
            <Input
              type="password"
              value={newPw}
              onChange={(e) => setNewPw(e.target.value)}
              minLength={8}
              required
            />
          </div>
          <Button type="submit" variant="primary">
            Update Password
          </Button>
        </form>
      </Card>

      <Card className="p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-accent" />
            <h3 className="text-[15px] font-semibold text-text">System Health</h3>
          </div>
          <Button size="sm" variant="secondary" onClick={() => void healthQuery.refetch()}>
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
        </div>
        {h ? (
          <div className="grid grid-cols-2 gap-2.5 text-[12px] tabular-nums">
            <div className="rounded-[8px] bg-surface2 p-2.5">
              <div className="text-muted">Status</div>
              <div className="font-semibold text-text">{String(h.status)} (v{String(h.version)})</div>
            </div>
            <div className="rounded-[8px] bg-surface2 p-2.5">
              <div className="text-muted">Uptime</div>
              <div className="font-semibold text-text">{String(h.uptime)}s</div>
            </div>
            <div className="rounded-[8px] bg-surface2 p-2.5">
              <div className="text-muted">Scheduled Backlog</div>
              <div className="font-semibold text-text">{String(h.scheduledBacklog)}</div>
            </div>
            <div className="rounded-[8px] bg-surface2 p-2.5">
              <div className="text-muted">Failed / Review</div>
              <div className="font-semibold text-text">{String(h.failedCount)}</div>
            </div>
            <div className="rounded-[8px] bg-surface2 p-2.5">
              <div className="text-muted">Cloudinary</div>
              <div className="font-semibold text-text">
                {h.cloudinaryConfigured ? 'Configured' : 'Not set'}
              </div>
            </div>
            <div className="rounded-[8px] bg-surface2 p-2.5">
              <div className="text-muted">IG OAuth App</div>
              <div className="font-semibold text-text">
                {h.instagramOAuthConfigured ? 'Configured' : 'Awaiting Meta keys'}
              </div>
            </div>
          </div>
        ) : null}
      </Card>

      <Card className="p-5 space-y-3">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-accent" />
          <h3 className="text-[15px] font-semibold text-text">Appearance &amp; Compliance</h3>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[13px] text-text2">Current Theme: {theme}</span>
          <Button variant="secondary" onClick={toggleTheme}>
            Switch to {theme === 'light' ? 'Dark' : 'Light'} Mode
          </Button>
        </div>
        <div className="flex flex-wrap gap-3 pt-2 text-[12px] text-accent">
          <a href="/privacy" target="_blank" rel="noreferrer" className="hover:underline">
            Privacy Policy
          </a>
          <a href="/terms" target="_blank" rel="noreferrer" className="hover:underline">
            Terms of Service
          </a>
          <a href="/data-deletion" target="_blank" rel="noreferrer" className="hover:underline">
            Data Deletion Instructions
          </a>
        </div>
      </Card>
    </div>
  );
};
