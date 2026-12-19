import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Plus,
  Workflow,
  Copy,
  Download,
  GitBranch,
  MessageSquareText,
  Sparkles,
  ShoppingBag,
  HelpCircle,
  UserPlus,
  LifeBuoy,
  MessageCircle,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api } from '../lib/api';
import { PhonePreview } from '../components/PhonePreview';
import { Badge, Button, Card, EmptyState, Input, Modal, Select, Textarea } from '../components/ui/Primitives';

const TEMPLATES = [
  { id: 'comment_dm', label: 'Comment to DM', desc: 'Reply to comments & deliver product link via DM', icon: <MessageSquareText className="h-4 w-4" /> },
  { id: 'dm_keyword', label: 'DM Keyword Reply', desc: 'Respond automatically to PRICE, SHIPPING, BUY', icon: <MessageCircle className="h-4 w-4" /> },
  { id: 'story_reply', label: 'Story Reply Automation', desc: 'Reply when someone responds to your Story', icon: <Sparkles className="h-4 w-4" /> },
  { id: 'product_link', label: 'Product Link Delivery', desc: 'Direct Shopify link with UTM click tracking', icon: <ShoppingBag className="h-4 w-4" /> },
  { id: 'faq', label: 'FAQ Automation', desc: 'Interactive quick-reply product answers', icon: <HelpCircle className="h-4 w-4" /> },
  { id: 'collect_info', label: 'Collect Customer Info', desc: 'Capture preferences into CRM custom fields', icon: <UserPlus className="h-4 w-4" /> },
  { id: 'support', label: 'Customer Support', desc: 'Route complex inquiries to Unified Inbox', icon: <LifeBuoy className="h-4 w-4" /> },
  { id: 'blank', label: 'Blank Visual Workflow', desc: 'Start with an open React Flow canvas', icon: <GitBranch className="h-4 w-4" /> },
];

export const AutomationsPage: React.FC<{ defaultFilter?: string }> = ({ defaultFilter = 'all' }) => {
  const { resolvedAccountId, activeAccount, accounts, setAccount, toast } = useApp();
  const qc = useQueryClient();
  const navigate = useNavigate();

  const [statusFilter, setStatusFilter] = useState(defaultFilter);
  const [launcherOpen, setLauncherOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState(1);

  // 10-step Comment-to-DM wizard state
  const [name, setName] = useState('SkinLuxe TRIM Comment-to-DM');
  const [targetScope, setTargetScope] = useState('all_reels');
  const [keywordsText, setKeywordsText] = useState('TRIM, TRIMMER, LINK');
  const [matchMode, setMatchMode] = useState('whole_word');
  const [publicReplyEnabled, setPublicReplyEnabled] = useState(true);
  const [publicRepliesText, setPublicRepliesText] = useState(
    'The link is waiting for you in your DMs! 🤍😉\nJust sent it your way! 💕\nCheck your inbox, gorgeous! ✨'
  );
  const [publicReplyFallback, setPublicReplyFallback] = useState(
    'Please send us a quick DM so we can share the link with you! 🤍'
  );
  const [openingDmEnabled, setOpeningDmEnabled] = useState(true);
  const [openingDmText, setOpeningDmText] = useState(
    "Hey gorgeous! 💕\nSo glad you're interested in our SkinLuxe Trimmer.\nWould you like me to send you the product link?"
  );
  const [openingButtonLabel, setOpeningButtonLabel] = useState('Yes, send me the link! 🤍');
  const [productId, setProductId] = useState('');
  const [productUrl, setProductUrl] = useState('https://vilena.store/products/skinluxe-bikini-trimmer');
  const [productMessageText, setProductMessageText] = useState(
    'Here you go! ✨\nDiscover the Vilena SkinLuxe Trimmer and make your grooming routine effortless.'
  );
  const [websiteButtonLabel, setWebsiteButtonLabel] = useState('Shop Now 🛍️');
  const [followUpText, setFollowUpText] = useState('');
  const [applyTag, setApplyTag] = useState('Interested in SkinLuxe');

  const automationsQuery = useQuery({
    queryKey: ['automations', resolvedAccountId],
    enabled: Boolean(resolvedAccountId),
    queryFn: () => api.get<Array<Record<string, unknown>>>('/api/automations', resolvedAccountId!),
  });

  const productsQuery = useQuery({
    queryKey: ['products', resolvedAccountId],
    enabled: Boolean(resolvedAccountId),
    queryFn: () => api.get<Array<Record<string, unknown>>>('/api/products', resolvedAccountId!),
  });

  const items = (automationsQuery.data || []).filter((a) =>
    statusFilter === 'all' ? true : String(a.status) === statusFilter
  );
  const products = productsQuery.data || [];

  const handleTemplateSelect = async (tplId: string) => {
    setLauncherOpen(false);
    if (tplId === 'blank') {
      navigate('/flow-builder');
      return;
    }
    if (tplId === 'dm_keyword' || tplId === 'story_reply' || tplId === 'faq' || tplId === 'collect_info' || tplId === 'support') {
      if (!resolvedAccountId) {
        toast('Connect or select an Instagram account first', 'error');
        return;
      }
      const triggerType = tplId === 'story_reply' ? 'story_reply' : 'dm';
      const defaultKeywords =
        tplId === 'dm_keyword'
          ? ['PRICE', 'SHIPPING', 'BUY', 'DETAILS']
          : tplId === 'faq'
          ? ['FAQ', 'HELP', 'INFO']
          : ['SUPPORT'];
      const graph = {
        nodes: [
          {
            id: 'trigger_1',
            type: triggerType === 'story_reply' ? 'story_reply' : 'dm_received',
            category: 'trigger',
            label: `${tplId.toUpperCase()} Trigger`,
            position: { x: 220, y: 40 },
            config: {
              triggerType,
              targetScope: 'all_posts',
              keywords: defaultKeywords,
              matchMode: 'contains',
              normalizePunctuation: true,
            },
          },
          {
            id: 'msg_1',
            type: tplId === 'support' ? 'open_human_support' : 'text_dm',
            category: tplId === 'support' ? 'action' : 'message',
            label: tplId === 'support' ? 'Transfer to Support' : 'Auto Reply DM',
            position: { x: 220, y: 200 },
            config:
              tplId === 'support'
                ? {}
                : {
                    text:
                      tplId === 'dm_keyword'
                        ? 'The Vilena SkinLuxe Trimmer is currently $45.95 🤍 Would you like the link or shipping details?'
                        : 'Thanks for reaching out! How can we help today?',
                    quickReplies: [
                      { title: 'Shop Now', payload: 'SHOP' },
                      { title: 'Shipping Info', payload: 'SHIPPING' },
                    ],
                  },
          },
        ],
        edges: [{ id: 'e1', source: 'trigger_1', target: 'msg_1' }],
      };
      const saved = await api.post<{ automation: { id: number } }>(
        '/api/automations',
        {
          name: TEMPLATES.find((t) => t.id === tplId)?.label || 'New Automation',
          triggerType,
          graph,
        },
        resolvedAccountId
      );
      navigate(`/flow-builder?id=${saved.automation.id}`);
      return;
    }

    // Comment-to-DM / Product link wizard
    setWizardStep(1);
    setWizardOpen(true);
  };

  const submitWizard = async (activateImmediately: boolean) => {
    if (!resolvedAccountId) {
      toast('Select an Instagram account first', 'error');
      return;
    }
    try {
      const res = await api.post<{ ok: boolean; automation?: { id: number }; errors?: string[] }>(
        '/api/automations/quick-wizard',
        {
          name,
          targetScope,
          keywords: keywordsText
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          matchMode,
          publicReplyEnabled,
          publicReplies: publicRepliesText
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean),
          publicReplyFallback,
          openingDmEnabled,
          openingDmText,
          openingButtonLabel,
          productId: productId ? parseInt(productId, 10) : null,
          productUrl,
          productMessageText,
          websiteButtonLabel,
          followUpText,
          applyTag,
          activateImmediately,
        },
        resolvedAccountId
      );
      if (!res.ok) {
        toast(res.errors?.join(', ') || 'Validation failed', 'error');
        return;
      }
      toast(
        activateImmediately ? 'Automation activated!' : 'Saved as draft',
        'success'
      );
      setWizardOpen(false);
      void qc.invalidateQueries({ queryKey: ['automations'] });
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  const toggleStatus = async (a: Record<string, unknown>) => {
    if (!resolvedAccountId) return;
    if (a.status === 'active') {
      await api.post(`/api/automations/${a.id}/status`, { status: 'paused' }, resolvedAccountId);
      toast('Automation paused', 'info');
    } else {
      await api.post(`/api/automations/${a.id}/publish`, {}, resolvedAccountId);
      toast('Automation activated', 'success');
    }
    void qc.invalidateQueries({ queryKey: ['automations'] });
  };

  const duplicate = async (id: number) => {
    if (!resolvedAccountId) return;
    await api.post(`/api/automations/${id}/duplicate`, {}, resolvedAccountId);
    toast('Automation duplicated', 'success');
    void qc.invalidateQueries({ queryKey: ['automations'] });
  };

  const exportJson = async (id: number, autoName: string) => {
    if (!resolvedAccountId) return;
    const data = await api.get<Record<string, unknown>>(
      `/api/automations/${id}/export`,
      resolvedAccountId
    );
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${autoName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const publicPreviewLines = publicRepliesText
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-semibold text-text">Automations</h2>
          <p className="text-[13px] text-text2">
            Turn Instagram interactions into conversations and product clicks.
          </p>
        </div>
        <Button variant="primary" onClick={() => setLauncherOpen(true)}>
          <Plus className="h-4 w-4" />
          Create automation
        </Button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-1 rounded-[8px] border border-border bg-surface2 p-1 w-fit text-[12px]">
        {['all', 'active', 'draft', 'paused', 'requires_attention'].map((f) => (
          <button
            key={f}
            onClick={() => setStatusFilter(f)}
            className={`rounded-[6px] px-3 py-1 font-medium capitalize ${
              statusFilter === f ? 'bg-surface text-text shadow-sm' : 'text-text2'
            }`}
          >
            {f.replace('_', ' ')}
          </button>
        ))}
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={<Workflow className="h-5 w-5" />}
          title="No automations yet"
          description="Create a Comment-to-DM automation in under 2 minutes with our guided wizard or build a custom visual flow."
          action={
            <Button variant="primary" onClick={() => setLauncherOpen(true)}>
              Create automation
            </Button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-3">
          {items.map((a) => {
            const keywords = (a.keywords as string[] | undefined) || [];
            const isActive = a.status === 'active';
            return (
              <Card key={String(a.id)} className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[15px] font-semibold text-text">{String(a.name)}</span>
                      <Badge tone={isActive ? 'success' : a.status === 'requires_attention' ? 'warning' : 'neutral'}>
                        {String(a.status)}
                      </Badge>
                      <Badge tone="neutral">{String(a.trigger_type)}</Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {keywords.map((kw) => (
                        <Badge key={kw} tone="accent">
                          {kw}
                        </Badge>
                      ))}
                      <span className="text-[11px] text-muted">
                        Target: {String(a.targetScope || 'all_posts').replace('_', ' ')} ·{' '}
                        {String(a.assigned_posts_count || 0)} pinned media
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-4">
                    <div className="flex items-center gap-4 text-[12px] tabular-nums">
                      <div>
                        <div className="text-muted text-[11px]">Triggers</div>
                        <div className="font-semibold text-text">{String(a.stats_triggers || 0)}</div>
                      </div>
                      <div>
                        <div className="text-muted text-[11px]">DMs Sent</div>
                        <div className="font-semibold text-text">{String(a.stats_sent || 0)}</div>
                      </div>
                      <div>
                        <div className="text-muted text-[11px]">Link Clicks</div>
                        <div className="font-semibold text-text">{String(a.stats_clicks || 0)}</div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <Button
                        size="sm"
                        variant={isActive ? 'secondary' : 'primary'}
                        onClick={() => void toggleStatus(a)}
                      >
                        {isActive ? 'Pause' : 'Activate'}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => navigate(`/flow-builder?id=${a.id}`)}
                      >
                        <GitBranch className="h-3.5 w-3.5" />
                        Flow
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void duplicate(Number(a.id))}
                        title="Duplicate"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void exportJson(Number(a.id), String(a.name))}
                        title="Export JSON"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Template Launcher Modal */}
      <Modal
        open={launcherOpen}
        onOpenChange={setLauncherOpen}
        title="Create Automation"
        description="Choose a guided workflow or start from a blank visual canvas."
        maxWidthClass="max-w-2xl"
      >
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {TEMPLATES.map((tpl) => (
            <button
              key={tpl.id}
              onClick={() => void handleTemplateSelect(tpl.id)}
              className="flex items-start gap-3 rounded-[10px] border border-border bg-surface2/40 p-3.5 text-left hover:border-accent hover:bg-accent-subtle/40 transition-colors"
            >
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] bg-accent-subtle text-accent">
                {tpl.icon}
              </div>
              <div>
                <div className="text-[13px] font-semibold text-text">{tpl.label}</div>
                <div className="mt-0.5 text-[12px] text-text2">{tpl.desc}</div>
              </div>
            </button>
          ))}
        </div>
      </Modal>

      {/* 10-Step Comment-to-DM Wizard + Live Preview Modal */}
      <Modal
        open={wizardOpen}
        onOpenChange={setWizardOpen}
        title="Comment-to-DM Automation Wizard"
        description={`Step ${wizardStep} of 10 · Live preview updates automatically`}
        maxWidthClass="max-w-4xl"
      >
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
          <div className="lg:col-span-3 space-y-4">
            {/* Step indicator */}
            <div className="flex flex-wrap gap-1">
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((s) => (
                <button
                  key={s}
                  onClick={() => setWizardStep(s)}
                  className={`h-6 w-6 rounded-full text-[11px] font-semibold tabular-nums ${
                    wizardStep === s
                      ? 'bg-accent text-white dark:text-[#101412]'
                      : 'bg-surface2 text-text2'
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>

            {wizardStep === 1 && (
              <div className="space-y-3">
                <div className="text-[14px] font-semibold text-text">Step 1 — Select Instagram Account &amp; Name</div>
                <Select
                  className="w-full"
                  value={String(resolvedAccountId || '')}
                  onChange={(e) => setAccount(parseInt(e.target.value, 10))}
                >
                  {accounts.filter((a) => a.isActive).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} (@{a.username})
                    </option>
                  ))}
                </Select>
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Automation Name" />
              </div>
            )}

            {wizardStep === 2 && (
              <div className="space-y-3">
                <div className="text-[14px] font-semibold text-text">Step 2 — Select Posts or Reels</div>
                <Select value={targetScope} onChange={(e) => setTargetScope(e.target.value)} className="w-full">
                  <option value="all_reels">All Reels (Existing &amp; Future)</option>
                  <option value="all_posts">All Posts &amp; Reels</option>
                  <option value="future_posts">Future Posts &amp; Reels Only</option>
                  <option value="next_post">Next Published Post</option>
                  <option value="specific_posts">Specific Posts / Attached Smart Schedule</option>
                </Select>
              </div>
            )}

            {wizardStep === 3 && (
              <div className="space-y-3">
                <div className="text-[14px] font-semibold text-text">Step 3 — Configure Trigger Keywords</div>
                <Input
                  value={keywordsText}
                  onChange={(e) => setKeywordsText(e.target.value)}
                  placeholder="TRIM, TRIMMER, LINK"
                />
                <Select value={matchMode} onChange={(e) => setMatchMode(e.target.value)} className="w-full">
                  <option value="whole_word">Whole-word match (avoids unrelated matches like trimming)</option>
                  <option value="contains">Contains keyword</option>
                  <option value="exact">Exact match</option>
                  <option value="starts_with">Starts with</option>
                  <option value="any_comment">Any comment</option>
                </Select>
                <Input
                  value={applyTag}
                  onChange={(e) => setApplyTag(e.target.value)}
                  placeholder="Auto-apply CRM tag (e.g. Interested in SkinLuxe)"
                />
              </div>
            )}

            {wizardStep === 4 && (
              <div className="space-y-3">
                <div className="text-[14px] font-semibold text-text">Step 4 — Public Reply Variations</div>
                <label className="flex items-center gap-2 text-[13px] text-text">
                  <input
                    type="checkbox"
                    checked={publicReplyEnabled}
                    onChange={(e) => setPublicReplyEnabled(e.target.checked)}
                  />
                  Post a rotating public comment reply
                </label>
                <Textarea
                  rows={4}
                  value={publicRepliesText}
                  onChange={(e) => setPublicRepliesText(e.target.value)}
                  placeholder="One reply variation per line"
                />
                <Input
                  value={publicReplyFallback}
                  onChange={(e) => setPublicReplyFallback(e.target.value)}
                  placeholder="Fallback reply if Private DM delivery fails (never falsely claim DM was sent)"
                />
              </div>
            )}

            {wizardStep === 5 && (
              <div className="space-y-3">
                <div className="text-[14px] font-semibold text-text">Step 5 — Configure Opening DM</div>
                <label className="flex items-center gap-2 text-[13px] text-text">
                  <input
                    type="checkbox"
                    checked={openingDmEnabled}
                    onChange={(e) => setOpeningDmEnabled(e.target.checked)}
                  />
                  Send opening private reply with opt-in button (opens 24h window when tapped)
                </label>
                <Textarea
                  rows={4}
                  value={openingDmText}
                  onChange={(e) => setOpeningDmText(e.target.value)}
                />
              </div>
            )}

            {wizardStep === 6 && (
              <div className="space-y-3">
                <div className="text-[14px] font-semibold text-text">Step 6 — Interaction Button</div>
                <Input
                  value={openingButtonLabel}
                  onChange={(e) => setOpeningButtonLabel(e.target.value)}
                  maxLength={20}
                  placeholder="Yes, send me the link!"
                />
                <p className="text-[11px] text-muted">
                  Uses official Instagram Quick Reply (max 20 chars) so tapping qualifies as a DM interaction and opens the 24h messaging window.
                </p>
              </div>
            )}

            {wizardStep === 7 && (
              <div className="space-y-3">
                <div className="text-[14px] font-semibold text-text">Step 7 — Product Message &amp; Shopify Link</div>
                <Select
                  className="w-full"
                  value={productId}
                  onChange={(e) => {
                    const pid = e.target.value;
                    setProductId(pid);
                    const found = products.find((p) => String(p.id) === pid);
                    if (found?.shopify_url) setProductUrl(String(found.shopify_url));
                  }}
                >
                  <option value="">— Optional: Link Saved Product —</option>
                  {products.map((p) => (
                    <option key={String(p.id)} value={String(p.id)}>
                      {String(p.name)}
                    </option>
                  ))}
                </Select>
                <Input
                  value={productUrl}
                  onChange={(e) => setProductUrl(e.target.value)}
                  placeholder="https://vilena.store/products/skinluxe-bikini-trimmer"
                />
                <Textarea
                  rows={3}
                  value={productMessageText}
                  onChange={(e) => setProductMessageText(e.target.value)}
                />
                <Input
                  value={websiteButtonLabel}
                  onChange={(e) => setWebsiteButtonLabel(e.target.value)}
                  maxLength={20}
                  placeholder="Shop Now 🛍️"
                />
              </div>
            )}

            {wizardStep === 8 && (
              <div className="space-y-3">
                <div className="text-[14px] font-semibold text-text">Step 8 — Optional Eligible Follow-up</div>
                <Textarea
                  rows={3}
                  value={followUpText}
                  onChange={(e) => setFollowUpText(e.target.value)}
                  placeholder="Optional follow-up DM sent 15 minutes later (only if 24h messaging window is open)"
                />
              </div>
            )}

            {wizardStep === 9 && (
              <div className="space-y-2">
                <div className="text-[14px] font-semibold text-text">Step 9 — Review Conversation Preview</div>
                <p className="text-[13px] text-text2">
                  Inspect the live Instagram conversation preview on the right to verify the customer experience from comment to Shopify link delivery.
                </p>
              </div>
            )}

            {wizardStep === 10 && (
              <div className="space-y-3">
                <div className="text-[14px] font-semibold text-text">Step 10 — Save or Activate Automation</div>
                <p className="text-[13px] text-text2">
                  Activate immediately to listen for matching comments on @{activeAccount?.username || 'account'}, or save as Draft to edit further in the Visual Flow Builder.
                </p>
                <div className="flex flex-wrap gap-2 pt-2">
                  <Button variant="secondary" onClick={() => void submitWizard(false)}>
                    Save Draft
                  </Button>
                  <Button variant="primary" onClick={() => void submitWizard(true)}>
                    Activate Automation
                  </Button>
                </div>
              </div>
            )}

            <div className="flex justify-between border-t border-border pt-3">
              <Button
                size="sm"
                variant="secondary"
                disabled={wizardStep <= 1}
                onClick={() => setWizardStep((s) => Math.max(1, s - 1))}
              >
                Previous
              </Button>
              {wizardStep < 10 ? (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => setWizardStep((s) => Math.min(10, s + 1))}
                >
                  Next Step
                </Button>
              ) : null}
            </div>
          </div>

          <div className="lg:col-span-2">
            <PhonePreview
              username={activeAccount?.username || 'myskinvilena'}
              sampleComment={keywordsText.split(',')[0]?.trim() || 'TRIM'}
              publicReply={publicReplyEnabled ? publicPreviewLines[0] : undefined}
              openingDmEnabled={openingDmEnabled}
              openingDmText={openingDmText}
              openingButtonLabel={openingButtonLabel}
              productMessageText={productMessageText}
              websiteButtonLabel={websiteButtonLabel}
              followUpText={followUpText || undefined}
            />
          </div>
        </div>
      </Modal>
    </div>
  );
};
