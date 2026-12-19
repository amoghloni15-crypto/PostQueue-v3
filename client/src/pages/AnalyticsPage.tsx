import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Printer, RefreshCw } from 'lucide-react';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts';
import { useApp } from '../context/AppContext';
import { api } from '../lib/api';
import { Badge, Button, Card, Select } from '../components/ui/Primitives';

export const AnalyticsPage: React.FC = () => {
  const { activeAccountId, resolvedAccountId, toast } = useApp();
  const qc = useQueryClient();
  const [days, setDays] = useState(30);

  const analyticsQuery = useQuery({
    queryKey: ['analytics-full', activeAccountId, days],
    queryFn: () =>
      api.get<Record<string, unknown>>(`/api/analytics?accountId=${activeAccountId}&days=${days}`),
  });

  const data = analyticsQuery.data as
    | {
        publishing: Record<string, unknown>;
        engagement: Record<string, number | null>;
        automation: Record<string, unknown>;
        shopify: { orders_count: number; revenue: number };
        funnel: Array<{ stage: string; count: number | null; note: string }>;
        campaigns: Array<Record<string, unknown>>;
      }
    | undefined;

  const syncInsights = async () => {
    if (!resolvedAccountId) return;
    const res = await api.post<{ ok: boolean; synced: number }>(
      '/api/analytics/sync-insights',
      {},
      resolvedAccountId
    );
    toast(`Synced Insights for ${res.synced} published media item(s)`, 'success');
    void qc.invalidateQueries({ queryKey: ['analytics-full'] });
  };

  const exportCsv = () => {
    if (!data) return;
    const rows = [
      ['Stage', 'Count', 'Definition'],
      ...data.funnel.map((f) => [f.stage, f.count === null ? 'Unavailable' : String(f.count), f.note]),
    ];
    const csv = rows.map((r) => r.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = u;
    a.download = `postqueue-analytics-${days}d.csv`;
    a.click();
    URL.revokeObjectURL(u);
  };

  const pubRate = data?.publishing.successRate as
    | { value: number; numerator: number; denominator: number }
    | null
    | undefined;
  const ctr = data?.automation.clickThroughRate as
    | { value: number; numerator: number; denominator: number }
    | null
    | undefined;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[20px] font-semibold text-text">Analytics &amp; Attribution</h2>
          <p className="text-[13px] text-text2">
            Genuine database and Instagram Insights metrics with transparent formulas.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={String(days)} onChange={(e) => setDays(parseInt(e.target.value, 10))}>
            <option value="1">Today</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
          </Select>
          <Button variant="secondary" onClick={() => void syncInsights()}>
            <RefreshCw className="h-4 w-4" />
            Sync IG Insights
          </Button>
          <Button variant="secondary" onClick={exportCsv}>
            <Download className="h-4 w-4" />
            CSV
          </Button>
          <Button variant="secondary" onClick={() => window.print()}>
            <Printer className="h-4 w-4" />
            Print
          </Button>
        </div>
      </div>

      {/* Metrics summary */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricBox
          title="Publishing Success Rate"
          value={pubRate ? `${pubRate.value}%` : 'Unavailable'}
          formula={pubRate ? `${pubRate.numerator} posted / ${pubRate.denominator} finished` : 'No finished posts yet'}
        />
        <MetricBox
          title="Unique Link CTR"
          value={ctr ? `${ctr.value}%` : 'Unavailable'}
          formula={ctr ? `${ctr.numerator} unique clicks / ${ctr.denominator} DMs sent` : 'No outbound DMs yet'}
        />
        <MetricBox
          title="Instagram Views"
          value={data?.engagement.views !== null && data?.engagement.views !== undefined ? data.engagement.views.toLocaleString() : 'Unavailable'}
          formula="Requires instagram_business_manage_insights"
        />
        <MetricBox
          title="Attributed Orders"
          value={String(data?.shopify.orders_count ?? 0)}
          formula={`Revenue: ${Number(data?.shopify.revenue || 0).toFixed(2)} (UTM matched)`}
        />
      </div>

      {/* Conversion Funnel */}
      <Card className="p-5 space-y-4">
        <div>
          <h3 className="text-[15px] font-semibold text-text">Marketing Conversion Funnel</h3>
          <p className="text-[12px] text-text2">
            Distinguishes unavailable external metrics from true zero counts.
          </p>
        </div>
        <div className="h-[240px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={(data?.funnel || []).map((f) => ({ stage: f.stage, count: f.count ?? 0 }))}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis dataKey="stage" tick={{ fontSize: 11, fill: 'var(--muted)' }} />
              <YAxis tick={{ fontSize: 11, fill: 'var(--muted)' }} allowDecimals={false} />
              <Tooltip />
              <Bar dataKey="count" fill="var(--accent)" radius={[6, 6, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {(data?.funnel || []).map((f) => (
            <div key={f.stage} className="rounded-[8px] border border-border bg-surface2/50 p-2.5">
              <div className="text-[11px] text-muted">{f.stage}</div>
              <div className="mt-1 text-[18px] font-semibold text-text tabular-nums">
                {f.count === null ? '—' : f.count.toLocaleString()}
              </div>
              <div className="mt-0.5 text-[10px] text-text2">{f.note}</div>
            </div>
          ))}
        </div>
      </Card>

      {/* Campaign comparison */}
      <Card className="overflow-x-auto">
        <div className="border-b border-border px-4 py-3 text-[14px] font-semibold text-text">
          Campaign Performance Comparison
        </div>
        <table className="w-full text-left text-[13px]">
          <thead className="border-b border-border bg-surface2/60 text-[11px] uppercase text-muted">
            <tr>
              <th className="p-3">Campaign</th>
              <th className="p-3">Account</th>
              <th className="p-3">Status</th>
              <th className="p-3">Triggers</th>
              <th className="p-3">DMs Sent</th>
              <th className="p-3">Clicks</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {(data?.campaigns || []).map((c) => (
              <tr key={String(c.id)}>
                <td className="p-3 font-medium text-text">{String(c.name)}</td>
                <td className="p-3 text-text2">@{String(c.account_username)}</td>
                <td className="p-3">
                  <Badge tone={c.status === 'active' ? 'success' : 'neutral'}>
                    {String(c.status)}
                  </Badge>
                </td>
                <td className="p-3 tabular-nums">{String(c.stats_triggers || 0)}</td>
                <td className="p-3 tabular-nums">{String(c.stats_sent || 0)}</td>
                <td className="p-3 tabular-nums font-semibold">{String(c.stats_clicks || 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
};

const MetricBox: React.FC<{ title: string; value: string; formula: string }> = ({
  title,
  value,
  formula,
}) => (
  <Card className="p-4">
    <div className="text-[12px] font-medium text-text2">{title}</div>
    <div className="mt-1.5 text-[26px] font-semibold text-text tabular-nums">{value}</div>
    <div className="mt-1 text-[11px] text-muted">{formula}</div>
  </Card>
);
