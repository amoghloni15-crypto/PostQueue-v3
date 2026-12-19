import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Search,
  Send,
  UserCheck,
  Bot,
  Tag,
  Download,
  Trash2,
  Plus,
  Inbox as InboxIcon,
  Users,
  FileText,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api, getStoredToken } from '../lib/api';
import { Badge, Button, Card, EmptyState, Input, Modal, Select, Textarea } from '../components/ui/Primitives';

export const InboxPage: React.FC = () => {
  const { activeAccountId, resolvedAccountId, toast } = useApp();
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedConv, setSelectedConv] = useState<{ id: number; accountId: number } | null>(null);
  const [replyText, setReplyText] = useState('');
  const [newTag, setNewTag] = useState('');

  const convsQuery = useQuery({
    queryKey: ['inbox-convs', activeAccountId, statusFilter, search],
    queryFn: () => {
      const qs = new URLSearchParams();
      qs.set('accountId', String(activeAccountId));
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (search.trim()) qs.set('search', search.trim());
      return api.get<Array<Record<string, unknown>>>(`/api/inbox/conversations?${qs.toString()}`);
    },
    refetchInterval: 10_000,
  });

  const detailQuery = useQuery({
    queryKey: ['inbox-detail', selectedConv?.id],
    enabled: Boolean(selectedConv),
    queryFn: () =>
      api.get<{
        conversation: Record<string, unknown>;
        messages: Array<Record<string, unknown>>;
      }>(`/api/inbox/conversations/${selectedConv!.id}`, selectedConv!.accountId),
    refetchInterval: 8_000,
  });

  const templatesQuery = useQuery({
    queryKey: ['message-templates', selectedConv?.accountId || resolvedAccountId],
    enabled: Boolean(selectedConv?.accountId || resolvedAccountId),
    queryFn: () =>
      api.get<Array<Record<string, unknown>>>(
        '/api/message-templates',
        (selectedConv?.accountId || resolvedAccountId)!
      ),
  });

  const linksQuery = useQuery({
    queryKey: ['links', selectedConv?.accountId || resolvedAccountId],
    queryFn: () => api.get<Array<Record<string, unknown>>>('/api/links'),
  });

  const conversations = convsQuery.data || [];
  const detail = detailQuery.data;
  const templates = templatesQuery.data || [];
  const links = linksQuery.data || [];

  const sendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedConv || !replyText.trim()) return;
    try {
      const res = await api.post<{ ok: boolean; error?: string }>(
        `/api/inbox/conversations/${selectedConv.id}/reply`,
        { text: replyText },
        selectedConv.accountId
      );
      if (!res.ok) toast(res.error || 'Send failed', 'error');
      else {
        setReplyText('');
        void qc.invalidateQueries({ queryKey: ['inbox-detail'] });
        void qc.invalidateQueries({ queryKey: ['inbox-convs'] });
      }
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  const toggleTakeover = async () => {
    if (!selectedConv || !detail) return;
    const next = !Boolean(detail.conversation.human_takeover);
    await api.patch(
      `/api/inbox/conversations/${selectedConv.id}`,
      { humanTakeover: next, automationPaused: next },
      selectedConv.accountId
    );
    toast(next ? 'Human takeover active — automation paused' : 'Automation resumed', 'info');
    void qc.invalidateQueries({ queryKey: ['inbox-detail'] });
  };

  const addTag = async () => {
    if (!selectedConv || !detail || !newTag.trim()) return;
    await api.post(
      `/api/contacts/${detail.conversation.contact_id}/tags`,
      { tag: newTag.trim() },
      selectedConv.accountId
    );
    setNewTag('');
    void qc.invalidateQueries({ queryKey: ['inbox-detail'] });
  };

  return (
    <div className="grid h-[calc(100vh-118px)] grid-cols-1 gap-3 lg:grid-cols-12">
      {/* Left Column: Conversations List */}
      <Card className="lg:col-span-3 flex flex-col overflow-hidden">
        <div className="border-b border-border p-3 space-y-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted" />
            <Input
              className="pl-8"
              placeholder="Search conversations…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <Select
            className="w-full"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">All Conversations</option>
            <option value="open">Open</option>
            <option value="pending">Pending</option>
            <option value="resolved">Resolved</option>
          </Select>
        </div>
        <div className="flex-1 overflow-y-auto divide-y divide-border">
          {conversations.length === 0 ? (
            <div className="p-6 text-center text-[12px] text-muted">
              No conversations yet. Incoming Instagram DMs and comment replies appear here.
            </div>
          ) : (
            conversations.map((c) => {
              const active = selectedConv?.id === Number(c.id);
              return (
                <button
                  key={String(c.id)}
                  onClick={() =>
                    setSelectedConv({ id: Number(c.id), accountId: Number(c.account_id) })
                  }
                  className={`w-full p-3 text-left transition-colors ${
                    active ? 'bg-accent-subtle' : 'hover:bg-surface2/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-semibold text-text">
                      {c.username ? `@${String(c.username)}` : String(c.display_name || c.ig_scoped_user_id)}
                    </span>
                    {Number(c.unread_count || 0) > 0 && (
                      <Badge tone="accent">{String(c.unread_count)}</Badge>
                    )}
                  </div>
                  <div className="mt-0.5 truncate text-[12px] text-text2">
                    {String(c.last_message_preview || 'No messages')}
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[10px] text-muted">
                    <span>@{String(c.account_username)}</span>
                    <span>{c.human_takeover ? 'Human' : 'Auto'}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </Card>

      {/* Middle Column: Thread & Composer */}
      <Card className="lg:col-span-6 flex flex-col overflow-hidden">
        {!detail ? (
          <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
            <InboxIcon className="mb-2 h-8 w-8 text-muted" />
            <div className="text-[14px] font-semibold text-text">Select a conversation</div>
            <p className="mt-1 text-[12px] text-muted">
              View message history, take over from automation, or insert tracked product links.
            </p>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
              <div>
                <div className="text-[14px] font-semibold text-text">
                  {detail.conversation.username
                    ? `@${String(detail.conversation.username)}`
                    : String(detail.conversation.ig_scoped_user_id)}
                </div>
                <div className="text-[11px] text-muted">
                  {detail.conversation.windowOpen
                    ? '24h Instagram messaging window open'
                    : '24h messaging window closed (HUMAN_AGENT 7d fallback if eligible)'}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="secondary" onClick={() => void toggleTakeover()}>
                  {detail.conversation.human_takeover ? (
                    <>
                      <Bot className="h-3.5 w-3.5" /> Resume Auto
                    </>
                  ) : (
                    <>
                      <UserCheck className="h-3.5 w-3.5" /> Take Over
                    </>
                  )}
                </Button>
                <Select
                  className="h-8 text-[12px]"
                  value={String(detail.conversation.status)}
                  onChange={(e) => {
                    void api
                      .patch(
                        `/api/inbox/conversations/${selectedConv!.id}`,
                        { status: e.target.value },
                        selectedConv!.accountId
                      )
                      .then(() => void qc.invalidateQueries({ queryKey: ['inbox-detail'] }));
                  }}
                >
                  <option value="open">Open</option>
                  <option value="pending">Pending</option>
                  <option value="resolved">Resolved</option>
                </Select>
              </div>
            </div>

            <div className="flex-1 space-y-2.5 overflow-y-auto p-4">
              {detail.messages.map((m) => {
                const isOut = m.direction === 'outbound';
                return (
                  <div
                    key={String(m.id)}
                    className={`flex flex-col ${isOut ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[78%] rounded-[12px] px-3.5 py-2 text-[13px] whitespace-pre-wrap ${
                        isOut
                          ? 'bg-accent text-white dark:text-[#101412]'
                          : 'border border-border bg-surface2 text-text'
                      }`}
                    >
                      {String(m.body)}
                    </div>
                    <span className="mt-0.5 text-[10px] text-muted tabular-nums">
                      {String(m.sender_type)} · {String(m.status)} ·{' '}
                      {String(m.created_at).slice(11, 16)}
                    </span>
                  </div>
                );
              })}
            </div>

            <form onSubmit={sendReply} className="border-t border-border p-3 space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {templates.slice(0, 3).map((tpl) => (
                  <button
                    key={String(tpl.id)}
                    type="button"
                    onClick={() => setReplyText((prev) => `${prev}${prev ? '\n' : ''}${String(tpl.body)}`)}
                    className="rounded-full border border-border bg-surface2 px-2.5 py-0.5 text-[11px] text-text2 hover:text-text"
                  >
                    + {String(tpl.name)}
                  </button>
                ))}
                {links.slice(0, 2).map((lk) => (
                  <button
                    key={String(lk.id)}
                    type="button"
                    onClick={() =>
                      setReplyText(
                        (prev) => `${prev}${prev ? '\n' : ''}${window.location.origin}/r/${String(lk.slug)}`
                      )
                    }
                    className="rounded-full border border-accent/30 bg-accent-subtle px-2.5 py-0.5 text-[11px] text-accent"
                  >
                    + Link: {String(lk.name)}
                  </button>
                ))}
              </div>
              <div className="flex gap-2">
                <Input
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  placeholder="Write a reply…"
                />
                <Button type="submit" variant="primary">
                  <Send className="h-4 w-4" />
                  Send
                </Button>
              </div>
            </form>
          </>
        )}
      </Card>

      {/* Right Column: Customer CRM Context */}
      <Card className="lg:col-span-3 overflow-y-auto p-4 space-y-4">
        {!detail ? (
          <div className="text-[12px] text-muted">Customer details will appear here.</div>
        ) : (
          <>
            <div>
              <div className="text-[14px] font-semibold text-text">Customer Profile</div>
              <div className="mt-1 text-[12px] text-text2">
                Scoped ID: {String(detail.conversation.ig_scoped_user_id)}
              </div>
              <div className="mt-1 text-[11px] text-muted">
                First seen: {String(detail.conversation.first_interaction_at || '').slice(0, 16)}
              </div>
              {Boolean(detail.conversation.source_keyword) && (
                <div className="mt-1 text-[11px] text-accent">
                  Source keyword: {String(detail.conversation.source_keyword)}
                </div>
              )}
              {Boolean(detail.conversation.source_campaign_name) && (
                <div className="mt-0.5 text-[11px] text-text2">
                  Campaign: {String(detail.conversation.source_campaign_name)}
                </div>
              )}
            </div>

            <div className="border-t border-border pt-3 space-y-2">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-text">
                <Tag className="h-3.5 w-3.5" />
                Tags
              </div>
              <div className="flex flex-wrap gap-1">
                {((detail.conversation.tags as string[]) || []).map((t) => (
                  <Badge key={t} tone="accent">
                    {t}
                  </Badge>
                ))}
              </div>
              <div className="flex gap-1.5">
                <Input
                  className="h-8 text-[12px]"
                  value={newTag}
                  onChange={(e) => setNewTag(e.target.value)}
                  placeholder="Add tag…"
                />
                <Button size="sm" variant="secondary" onClick={() => void addTag()}>
                  Add
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>
    </div>
  );
};

export const ContactsPage: React.FC = () => {
  const { resolvedAccountId, toast } = useApp();
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [segment, setSegment] = useState('all');
  const [selectedContactId, setSelectedContactId] = useState<number | null>(null);

  const contactsQuery = useQuery({
    queryKey: ['contacts', resolvedAccountId, search, segment],
    enabled: Boolean(resolvedAccountId),
    queryFn: () => {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (segment !== 'all') qs.set('segment', segment);
      return api.get<{ items: Array<Record<string, unknown>>; total: number }>(
        `/api/contacts?${qs.toString()}`,
        resolvedAccountId!
      );
    },
  });

  const detailQuery = useQuery({
    queryKey: ['contact-detail', resolvedAccountId, selectedContactId],
    enabled: Boolean(resolvedAccountId && selectedContactId),
    queryFn: () =>
      api.get<Record<string, unknown>>(
        `/api/contacts/${selectedContactId}`,
        resolvedAccountId!
      ),
  });

  const exportCsv = () => {
    if (!resolvedAccountId) return;
    fetch('/api/contacts/export.csv', {
      headers: {
        Authorization: `Bearer ${getStoredToken()}`,
        'X-Account-ID': String(resolvedAccountId),
      },
    })
      .then((r) => r.blob())
      .then((blob) => {
        const u = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = u;
        a.download = 'postqueue-contacts.csv';
        a.click();
        URL.revokeObjectURL(u);
      })
      .catch(() => toast('Export failed', 'error'));
  };

  const items = contactsQuery.data?.items || [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[20px] font-semibold text-text">Contacts CRM</h2>
          <p className="text-[13px] text-text2">
            Account-scoped Instagram contacts, tags, consent status, and interaction timelines.
          </p>
        </div>
        <Button variant="secondary" onClick={exportCsv}>
          <Download className="h-4 w-4" />
          Export CSV
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-64">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted" />
          <Input
            className="pl-8"
            placeholder="Search contacts…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Select value={segment} onChange={(e) => setSegment(e.target.value)}>
          <option value="all">All Contacts</option>
          <option value="eligible">24h Window Open</option>
          <option value="opted_out">Opted Out (STOP)</option>
        </Select>
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={<Users className="h-5 w-5" />}
          title="No contacts recorded yet"
          description="Contacts are created automatically when customers comment on your Reels, reply to Stories, or send DMs."
        />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead className="border-b border-border bg-surface2/60 text-[11px] uppercase text-muted">
              <tr>
                <th className="p-3">Contact</th>
                <th className="p-3">Source Keyword</th>
                <th className="p-3">Tags</th>
                <th className="p-3">Messaging Status</th>
                <th className="p-3">Last Interaction</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((c) => (
                <tr
                  key={String(c.id)}
                  onClick={() => setSelectedContactId(Number(c.id))}
                  className="cursor-pointer hover:bg-surface2/40"
                >
                  <td className="p-3 font-medium text-text">
                    {c.username ? `@${String(c.username)}` : String(c.ig_scoped_user_id)}
                  </td>
                  <td className="p-3 text-text2">{String(c.source_keyword || '—')}</td>
                  <td className="p-3">
                    <div className="flex flex-wrap gap-1">
                      {((c.tags as string[]) || []).map((t) => (
                        <Badge key={t} tone="accent">
                          {t}
                        </Badge>
                      ))}
                    </div>
                  </td>
                  <td className="p-3">
                    {c.optedOut ? (
                      <Badge tone="error">Opted Out</Badge>
                    ) : c.windowOpen ? (
                      <Badge tone="success">24h Open</Badge>
                    ) : (
                      <Badge tone="neutral">Window Closed</Badge>
                    )}
                  </td>
                  <td className="p-3 text-[12px] text-muted tabular-nums">
                    {String(c.last_interaction_at || '').slice(0, 16)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <Modal
        open={Boolean(selectedContactId)}
        onOpenChange={(o) => !o && setSelectedContactId(null)}
        title="Contact Details"
      >
        {detailQuery.data && (
          <div className="space-y-4 text-[13px]">
            <div>
              <div className="font-semibold text-text">
                {detailQuery.data.username
                  ? `@${String(detailQuery.data.username)}`
                  : String(detailQuery.data.ig_scoped_user_id)}
              </div>
              <div className="text-[12px] text-muted">
                Scoped ID: {String(detailQuery.data.ig_scoped_user_id)}
              </div>
            </div>
            <div className="flex justify-between items-center pt-2 border-t border-border">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  void api
                    .patch(
                      `/api/contacts/${selectedContactId}`,
                      { optedOut: !detailQuery.data?.optedOut },
                      resolvedAccountId!
                    )
                    .then(() => {
                      void qc.invalidateQueries({ queryKey: ['contact-detail'] });
                      void qc.invalidateQueries({ queryKey: ['contacts'] });
                    });
                }}
              >
                {detailQuery.data.optedOut ? 'Clear Opt-Out' : 'Mark Opted Out'}
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() => {
                  void api
                    .delete(`/api/contacts/${selectedContactId}`, resolvedAccountId!)
                    .then(() => {
                      setSelectedContactId(null);
                      toast('Contact deleted', 'info');
                      void qc.invalidateQueries({ queryKey: ['contacts'] });
                    });
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete Contact
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};

export const MessageTemplatesPage: React.FC = () => {
  const { resolvedAccountId, toast } = useApp();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [body, setBody] = useState('');

  const tplsQuery = useQuery({
    queryKey: ['message-templates', resolvedAccountId],
    enabled: Boolean(resolvedAccountId),
    queryFn: () =>
      api.get<Array<Record<string, unknown>>>('/api/message-templates', resolvedAccountId!),
  });

  const createTpl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvedAccountId || !name.trim() || !body.trim()) return;
    await api.post('/api/message-templates', { name, body }, resolvedAccountId);
    setName('');
    setBody('');
    toast('Saved response template created', 'success');
    void qc.invalidateQueries({ queryKey: ['message-templates'] });
  };

  const tpls = tplsQuery.data || [];

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
      <Card className="p-5">
        <h3 className="mb-3 text-[15px] font-semibold text-text">New Saved Response</h3>
        <form onSubmit={createTpl} className="space-y-3">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Template name (e.g. SkinLuxe Pricing)"
            required
          />
          <Textarea
            rows={5}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="The Vilena SkinLuxe Trimmer is currently $45.95 🤍..."
            required
          />
          <Button type="submit" variant="primary" className="w-full">
            <Plus className="h-4 w-4" />
            Save Template
          </Button>
        </form>
      </Card>

      <div className="lg:col-span-2 space-y-3">
        {tpls.length === 0 ? (
          <EmptyState
            icon={<FileText className="h-5 w-5" />}
            title="No saved message templates"
            description="Create reusable replies for your Unified Inbox and automation flows."
          />
        ) : (
          tpls.map((t) => (
            <Card key={String(t.id)} className="flex items-start justify-between gap-3 p-4">
              <div>
                <div className="text-[14px] font-semibold text-text">{String(t.name)}</div>
                <div className="mt-1 whitespace-pre-wrap text-[13px] text-text2">{String(t.body)}</div>
              </div>
              <Button
                size="sm"
                variant="danger"
                onClick={() => {
                  void api
                    .delete(`/api/message-templates/${t.id}`, resolvedAccountId!)
                    .then(() => void qc.invalidateQueries({ queryKey: ['message-templates'] }));
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </Card>
          ))
        )}
      </div>
    </div>
  );
};
