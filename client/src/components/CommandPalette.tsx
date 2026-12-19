import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, ArrowRight, Film, Workflow, Users, Package, CalendarClock, Instagram } from 'lucide-react';
import { Modal } from './ui/Primitives';
import { api } from '../lib/api';

const STATIC_PAGES = [
  { label: 'Dashboard', path: '/', section: 'Overview' },
  { label: 'Activity Logs', path: '/activity', section: 'Overview' },
  { label: 'Media Library', path: '/media', section: 'Content' },
  { label: 'Calendar', path: '/calendar', section: 'Content' },
  { label: 'Publishing Queue', path: '/queue', section: 'Content' },
  { label: 'Smart Schedule', path: '/smart-schedule', section: 'Content' },
  { label: 'Captions', path: '/captions', section: 'Content' },
  { label: 'Automations', path: '/automations', section: 'Automation' },
  { label: 'Flow Builder', path: '/flow-builder', section: 'Automation' },
  { label: 'Comment Rules', path: '/comment-rules', section: 'Automation' },
  { label: 'Message Templates', path: '/templates', section: 'Automation' },
  { label: 'Unified Inbox', path: '/inbox', section: 'Engagement' },
  { label: 'Contacts CRM', path: '/contacts', section: 'Engagement' },
  { label: 'Products', path: '/products', section: 'Business' },
  { label: 'Tracking Links', path: '/links', section: 'Business' },
  { label: 'Analytics', path: '/analytics', section: 'Business' },
  { label: 'Notifications', path: '/notifications', section: 'System' },
  { label: 'Instagram Accounts', path: '/accounts', section: 'System' },
  { label: 'Settings', path: '/settings', section: 'System' },
];

interface SearchResults {
  accounts: Array<{ id: number; name: string; username: string }>;
  videos: Array<{ id: string; name: string; account_id: number }>;
  automations: Array<{ id: number; name: string; status: string }>;
  contacts: Array<{ id: number; username: string | null; display_name: string | null }>;
  posts: Array<{ id: string; name: string; status: string; scheduled_date: string }>;
  products: Array<{ id: number; name: string; price: number | null; currency: string }>;
}

export const CommandPalette: React.FC<{
  open: boolean;
  onOpenChange: (v: boolean) => void;
}> = ({ open, onOpenChange }) => {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResults | null>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setResults(null);
      return;
    }
    const q = query.trim();
    if (!q) {
      setResults(null);
      return;
    }
    const t = setTimeout(() => {
      api
        .get<SearchResults>(`/api/search?q=${encodeURIComponent(q)}`)
        .then(setResults)
        .catch(() => setResults(null));
    }, 180);
    return () => clearTimeout(t);
  }, [open, query]);

  const matchingPages = STATIC_PAGES.filter(
    (p) =>
      !query.trim() ||
      p.label.toLowerCase().includes(query.toLowerCase()) ||
      p.section.toLowerCase().includes(query.toLowerCase())
  ).slice(0, 7);

  const go = (path: string) => {
    onOpenChange(false);
    navigate(path);
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Quick Command & Search"
      description="Jump to any page, account, video, automation, contact, or product"
      maxWidthClass="max-w-xl"
    >
      <div className="relative mb-3">
        <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted" />
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search pages, @accounts, videos, TRIM automations, contacts..."
          className="h-9 w-full rounded-[8px] border border-border bg-surface2 pl-9 pr-3 text-[13px] text-text placeholder:text-muted focus:border-accent focus:outline-none"
        />
      </div>

      <div className="max-h-[360px] space-y-3 overflow-y-auto pr-1">
        {matchingPages.length > 0 && (
          <div>
            <div className="mb-1 px-2 text-[11px] font-medium uppercase tracking-wider text-muted">
              Pages
            </div>
            <div className="space-y-0.5">
              {matchingPages.map((p) => (
                <button
                  key={p.path}
                  onClick={() => go(p.path)}
                  className="flex w-full items-center justify-between rounded-[8px] px-2.5 py-2 text-left text-[13px] hover:bg-surface2"
                >
                  <span className="font-medium text-text">{p.label}</span>
                  <span className="flex items-center gap-1 text-[11px] text-muted">
                    {p.section}
                    <ArrowRight className="h-3.5 w-3.5" />
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {results && (
          <>
            {results.accounts.length > 0 && (
              <ResultGroup
                title="Instagram Accounts"
                icon={<Instagram className="h-3.5 w-3.5" />}
                items={results.accounts.map((a) => ({
                  id: String(a.id),
                  label: `${a.name} (@${a.username})`,
                  onClick: () => go('/accounts'),
                }))}
              />
            )}
            {results.automations.length > 0 && (
              <ResultGroup
                title="Automations"
                icon={<Workflow className="h-3.5 w-3.5" />}
                items={results.automations.map((a) => ({
                  id: String(a.id),
                  label: `${a.name} · ${a.status}`,
                  onClick: () => go(`/flow-builder?id=${a.id}`),
                }))}
              />
            )}
            {results.videos.length > 0 && (
              <ResultGroup
                title="Media Library"
                icon={<Film className="h-3.5 w-3.5" />}
                items={results.videos.map((v) => ({
                  id: v.id,
                  label: v.name,
                  onClick: () => go('/media'),
                }))}
              />
            )}
            {results.posts.length > 0 && (
              <ResultGroup
                title="Scheduled Posts"
                icon={<CalendarClock className="h-3.5 w-3.5" />}
                items={results.posts.map((p) => ({
                  id: p.id,
                  label: `${p.name} (${p.scheduled_date || p.status})`,
                  onClick: () => go('/queue'),
                }))}
              />
            )}
            {results.contacts.length > 0 && (
              <ResultGroup
                title="Contacts"
                icon={<Users className="h-3.5 w-3.5" />}
                items={results.contacts.map((c) => ({
                  id: String(c.id),
                  label: c.username ? `@${c.username}` : c.display_name || `Contact #${c.id}`,
                  onClick: () => go('/contacts'),
                }))}
              />
            )}
            {results.products.length > 0 && (
              <ResultGroup
                title="Products"
                icon={<Package className="h-3.5 w-3.5" />}
                items={results.products.map((p) => ({
                  id: String(p.id),
                  label: `${p.name}${p.price ? ` · ${p.currency} ${p.price}` : ''}`,
                  onClick: () => go('/products'),
                }))}
              />
            )}
          </>
        )}
      </div>
    </Modal>
  );
};

const ResultGroup: React.FC<{
  title: string;
  icon: React.ReactNode;
  items: Array<{ id: string; label: string; onClick: () => void }>;
}> = ({ title, icon, items }) => (
  <div>
    <div className="mb-1 px-2 text-[11px] font-medium uppercase tracking-wider text-muted">
      {title}
    </div>
    <div className="space-y-0.5">
      {items.map((it) => (
        <button
          key={it.id}
          onClick={it.onClick}
          className="flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[13px] text-text hover:bg-surface2"
        >
          <span className="text-muted">{icon}</span>
          <span className="truncate">{it.label}</span>
        </button>
      ))}
    </div>
  </div>
);
