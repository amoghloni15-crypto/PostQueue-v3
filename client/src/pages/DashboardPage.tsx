import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  CalendarClock,
  CheckCircle2,
  Send,
  MousePointerClick,
  Plus,
  AlertTriangle,
  ArrowUpRight,
  Workflow,
  Activity,
} from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { useApp } from '../context/AppContext';
import { api } from '../lib/api';
import { Badge, Button, Card, EmptyState, Select } from '../components/ui/Primitives';

interface AnalyticsOverview {
  publishing: {
    scheduled: number;
    posted: number;
    failed: number;
    needsReview: number;
  };
  automation: {
    triggerEvents: number;
    openingDmsAccepted: number;
    dmsSent: number;
    uniqueLinkClicks: number;
  };
  series: Array<{ day: string; posted: number; failed: number }>;
  clickSeries: Array<{ day: string; clicks: number }>;
  campaigns: Array<{
    id: number;
    name: string;
    status: string;
    trigger_type: string;
    stats_triggers: number;
    stats_sent: number;
    stats_clicks: number;
    account_username: string;
  }>;
}

export const DashboardPage: React.FC = () => {
  const { user, accounts, activeAccountId, resolvedAccountId, setAccount } = useApp();
  const navigate = useNavigate();
  const [days, setDays] = useState(30);
  const [chartTab, setChartTab] = useState<'publishing' | 'clicks'>('publishing');

  const analyticsQuery = useQuery({
    queryKey: ['dashboard-analytics', activeAccountId, days],
    queryFn: () =>
      api.get<AnalyticsOverview>(`/api/analytics?accountId=${activeAccountId}&days=${days}`),
  });

  const upcomingQuery = useQuery({
    queryKey: ['dashboard-upcoming', resolvedAccountId],
    enabled: Boolean(resolvedAccountId),
    queryFn: () => api.get<Array<Record<string, unknown>>>('/api/queue?status=scheduled', resolvedAccountId!),
  });

  const logsQuery = useQuery({
    queryKey: ['dashboard-logs', activeAccountId],
    queryFn: () =>
      api.get<Array<Record<string, unknown>>>(
        `/api/logs?limit=8&accountId=${activeAccountId}`
      ),
  });

  const data = analyticsQuery.data;
  const upcoming = (upcomingQuery.data || []).slice(0, 5);
  const recentLogs = logsQuery.data || [];

  const todayStr = new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  });

  const chartData =
    chartTab === 'publishing'
      ? (data?.series || []).map((s) => ({ name: s.day.slice(5), primary: s.posted, secondary: s.failed }))
      : (data?.clickSeries || []).map((c) => ({ name: c.day.slice(5), primary: c.clicks, secondary: 0 }));

  return (
    <div className="space-y-6">
      {/* Top header row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-semibold tracking-tight text-text">
            Welcome back, {user?.username || 'Owner'}
          </h2>
          <p className="text-[13px] text-text2">{todayStr}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Date range"
            value={String(days)}
            onChange={(e) => setDays(parseInt(e.target.value, 10))}
          >
            <option value="1">Today</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
          </Select>

          <Button variant="secondary" onClick={() => navigate('/smart-schedule')}>
            <CalendarClock className="h-4 w-4" />
            Smart Schedule
          </Button>
          <Button variant="primary" onClick={() => navigate('/automations')}>
            <Plus className="h-4 w-4" />
            Create Automation
          </Button>
        </div>
      </div>

      {/* 4 compact KPI cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Scheduled Reels"
          value={data?.publishing.scheduled ?? 0}
          sub={`${data?.publishing.needsReview ?? 0} needing review`}
          icon={<CalendarClock className="h-4 w-4 text-accent" />}
        />
        <KpiCard
          label={`Published (${days}d)`}
          value={data?.publishing.posted ?? 0}
          sub={`${data?.publishing.failed ?? 0} failed`}
          icon={<CheckCircle2 className="h-4 w-4 text-success" />}
        />
        <KpiCard
          label="Automated DMs"
          value={
            (data?.automation.openingDmsAccepted ?? 0) + (data?.automation.dmsSent ?? 0)
          }
          sub={`${data?.automation.triggerEvents ?? 0} triggers matched`}
          icon={<Send className="h-4 w-4 text-accent" />}
        />
        <KpiCard
          label="Unique Link Clicks"
          value={data?.automation.uniqueLinkClicks ?? 0}
          sub="Bot previews filtered"
          icon={<MousePointerClick className="h-4 w-4 text-accent" />}
        />
      </div>

      {/* Second row: Chart + Account Health */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="p-5 lg:col-span-2">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-[15px] font-semibold text-text">Performance Overview</h3>
              <p className="text-[12px] text-text2">
                {chartTab === 'publishing'
                  ? 'Daily published vs failed Reels'
                  : 'Daily unique human product link clicks'}
              </p>
            </div>
            <div className="flex rounded-[8px] border border-border bg-surface2 p-0.5 text-[12px]">
              <button
                onClick={() => setChartTab('publishing')}
                className={`rounded-[6px] px-2.5 py-1 font-medium ${
                  chartTab === 'publishing' ? 'bg-surface text-text shadow-sm' : 'text-text2'
                }`}
              >
                Publishing
              </button>
              <button
                onClick={() => setChartTab('clicks')}
                className={`rounded-[6px] px-2.5 py-1 font-medium ${
                  chartTab === 'clicks' ? 'bg-surface text-text shadow-sm' : 'text-text2'
                }`}
              >
                Link Clicks
              </button>
            </div>
          </div>

          <div className="h-[230px] w-full">
            {chartData.length === 0 ? (
              <div className="flex h-full items-center justify-center text-[13px] text-muted">
                No activity recorded in this window yet.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: 'var(--muted)' }} />
                  <YAxis tick={{ fontSize: 11, fill: 'var(--muted)' }} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'var(--surface)',
                      borderColor: 'var(--border)',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="primary"
                    name={chartTab === 'publishing' ? 'Posted' : 'Clicks'}
                    stroke="var(--accent)"
                    fill="var(--accent-subtle)"
                    strokeWidth={2}
                  />
                  {chartTab === 'publishing' && (
                    <Area
                      type="monotone"
                      dataKey="secondary"
                      name="Failed"
                      stroke="var(--error)"
                      fill="transparent"
                      strokeWidth={1.5}
                    />
                  )}
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </Card>

        <Card className="p-5 flex flex-col">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-[15px] font-semibold text-text">Account Health</h3>
            <Button size="sm" variant="ghost" onClick={() => navigate('/accounts')}>
              Manage <ArrowUpRight className="h-3.5 w-3.5" />
            </Button>
          </div>
          <div className="flex-1 space-y-2.5 overflow-y-auto">
            {accounts.length === 0 ? (
              <EmptyState
                icon={<AlertTriangle className="h-5 w-5" />}
                title="No Instagram accounts"
                description="Connect your first Business or Creator account."
                action={
                  <Button size="sm" variant="primary" onClick={() => navigate('/accounts')}>
                    Connect Instagram
                  </Button>
                }
              />
            ) : (
              accounts.map((acc) => (
                <div
                  key={acc.id}
                  onClick={() => setAccount(acc.id)}
                  className="cursor-pointer rounded-[10px] border border-border bg-surface2/50 p-3 hover:border-accent/40 transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium text-text">
                        {acc.name}{' '}
                        <span className="font-normal text-text2">@{acc.username}</span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted tabular-nums">
                        {acc.scheduledCount} scheduled ·{' '}
                        {acc.publishingPaused ? 'Publishing paused' : 'Publishing active'}
                      </div>
                    </div>
                    {acc.needsReconnect ? (
                      <Badge tone="warning">Reconnect</Badge>
                    ) : (
                      <Badge tone="success">Connected</Badge>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </Card>
      </div>

      {/* Third row: Upcoming Posts & Active Automations */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-[15px] font-semibold text-text">Upcoming Scheduled Posts</h3>
            <Button size="sm" variant="ghost" onClick={() => navigate('/queue')}>
              View queue <ArrowUpRight className="h-3.5 w-3.5" />
            </Button>
          </div>
          {upcoming.length === 0 ? (
            <div className="py-8 text-center text-[13px] text-muted">
              No upcoming scheduled posts for the selected account.
            </div>
          ) : (
            <div className="divide-y divide-border">
              {upcoming.map((p) => (
                <div key={String(p.id)} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-medium text-text">
                      {String(p.name)}
                    </div>
                    <div className="truncate text-[12px] text-text2">
                      {String(p.caption || 'No caption')}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-[12px] font-medium text-text tabular-nums">
                      {String(p.scheduled_date || '')} {String(p.scheduled_time || '')}
                    </div>
                    {Boolean(p.automation_name) && (
                      <Badge tone="accent" className="mt-1">
                        {String(p.automation_name)}
                      </Badge>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-[15px] font-semibold text-text">Top Automations</h3>
            <Button size="sm" variant="ghost" onClick={() => navigate('/automations')}>
              All automations <ArrowUpRight className="h-3.5 w-3.5" />
            </Button>
          </div>
          {!data?.campaigns?.length ? (
            <div className="py-8 text-center text-[13px] text-muted">
              No automations created yet.
            </div>
          ) : (
            <div className="divide-y divide-border">
              {data.campaigns.slice(0, 5).map((c) => (
                <div key={c.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] bg-accent-subtle text-accent">
                      <Workflow className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium text-text">{c.name}</div>
                      <div className="text-[11px] text-muted">
                        @{c.account_username} · {c.trigger_type}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 text-[12px] tabular-nums shrink-0">
                    <span className="text-text2">{c.stats_triggers} triggers</span>
                    <span className="font-medium text-text">{c.stats_clicks} clicks</span>
                    <Badge tone={c.status === 'active' ? 'success' : 'neutral'}>{c.status}</Badge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Bottom: Recent Activity */}
      <Card className="p-5">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-accent" />
            <h3 className="text-[15px] font-semibold text-text">Recent Activity</h3>
          </div>
          <Button size="sm" variant="ghost" onClick={() => navigate('/activity')}>
            Full logs
          </Button>
        </div>
        {recentLogs.length === 0 ? (
          <div className="py-4 text-[13px] text-muted">No activity recorded yet.</div>
        ) : (
          <div className="space-y-1.5">
            {recentLogs.map((log, i) => (
              <div
                key={String(log.id || i)}
                className="flex items-center justify-between gap-3 rounded-[8px] bg-surface2/60 px-3 py-2 text-[12px]"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Badge
                    tone={
                      log.level === 'error'
                        ? 'error'
                        : log.level === 'warn'
                        ? 'warning'
                        : 'neutral'
                    }
                  >
                    {String(log.level)}
                  </Badge>
                  <span className="truncate text-text">{String(log.message)}</span>
                </div>
                <span className="shrink-0 text-[11px] text-muted tabular-nums">
                  {String(log.created_at || '').slice(0, 19).replace('T', ' ')}
                </span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
};

const KpiCard: React.FC<{
  label: string;
  value: number;
  sub: string;
  icon: React.ReactNode;
}> = ({ label, value, sub, icon }) => (
  <Card className="p-4">
    <div className="flex items-center justify-between">
      <span className="text-[12px] font-medium text-text2">{label}</span>
      <div className="flex h-7 w-7 items-center justify-center rounded-[8px] bg-surface2">
        {icon}
      </div>
    </div>
    <div className="mt-2 text-[28px] font-semibold leading-none tracking-tight text-text tabular-nums">
      {value.toLocaleString()}
    </div>
    <div className="mt-2 text-[11px] text-muted">{sub}</div>
  </Card>
);
