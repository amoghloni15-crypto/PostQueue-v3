import React, { useEffect, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Activity,
  Film,
  CalendarDays,
  ListChecks,
  Sparkles,
  MessageSquareQuote,
  Workflow,
  GitBranch,
  MessageSquareText,
  FileText,
  Inbox,
  Users,
  ShoppingBag,
  Link2,
  BarChart3,
  Bell,
  Instagram,
  Settings,
  LogOut,
  Search,
  Sun,
  Moon,
  ChevronLeft,
  ChevronRight,
  Menu,
  X,
  AlertTriangle,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { CommandPalette } from './CommandPalette';
import { cn, Select } from './ui/Primitives';

interface NavSection {
  title: string;
  items: Array<{ to: string; label: string; icon: React.ReactNode }>;
}

const NAV_SECTIONS: NavSection[] = [
  {
    title: 'Overview',
    items: [
      { to: '/', label: 'Dashboard', icon: <LayoutDashboard className="h-4 w-4 stroke-[1.75]" /> },
      { to: '/activity', label: 'Activity', icon: <Activity className="h-4 w-4 stroke-[1.75]" /> },
    ],
  },
  {
    title: 'Content',
    items: [
      { to: '/media', label: 'Media Library', icon: <Film className="h-4 w-4 stroke-[1.75]" /> },
      { to: '/calendar', label: 'Calendar', icon: <CalendarDays className="h-4 w-4 stroke-[1.75]" /> },
      { to: '/queue', label: 'Publishing Queue', icon: <ListChecks className="h-4 w-4 stroke-[1.75]" /> },
      { to: '/smart-schedule', label: 'Smart Schedule', icon: <Sparkles className="h-4 w-4 stroke-[1.75]" /> },
      { to: '/captions', label: 'Captions', icon: <MessageSquareQuote className="h-4 w-4 stroke-[1.75]" /> },
    ],
  },
  {
    title: 'Automation',
    items: [
      { to: '/automations', label: 'Automations', icon: <Workflow className="h-4 w-4 stroke-[1.75]" /> },
      { to: '/flow-builder', label: 'Flow Builder', icon: <GitBranch className="h-4 w-4 stroke-[1.75]" /> },
      { to: '/comment-rules', label: 'Comment Rules', icon: <MessageSquareText className="h-4 w-4 stroke-[1.75]" /> },
      { to: '/templates', label: 'Message Templates', icon: <FileText className="h-4 w-4 stroke-[1.75]" /> },
    ],
  },
  {
    title: 'Engagement',
    items: [
      { to: '/inbox', label: 'Inbox', icon: <Inbox className="h-4 w-4 stroke-[1.75]" /> },
      { to: '/contacts', label: 'Contacts', icon: <Users className="h-4 w-4 stroke-[1.75]" /> },
    ],
  },
  {
    title: 'Business',
    items: [
      { to: '/products', label: 'Products', icon: <ShoppingBag className="h-4 w-4 stroke-[1.75]" /> },
      { to: '/links', label: 'Links', icon: <Link2 className="h-4 w-4 stroke-[1.75]" /> },
      { to: '/analytics', label: 'Analytics', icon: <BarChart3 className="h-4 w-4 stroke-[1.75]" /> },
    ],
  },
];

const PAGE_TITLES: Record<string, string> = {
  '/': 'Dashboard',
  '/activity': 'Activity & Webhooks',
  '/media': 'Media Library',
  '/calendar': 'Content Calendar',
  '/queue': 'Publishing Queue',
  '/smart-schedule': 'Smart Schedule',
  '/captions': 'Caption Pools',
  '/automations': 'Automations',
  '/flow-builder': 'Visual Flow Builder',
  '/comment-rules': 'Comment Rules',
  '/templates': 'Message Templates',
  '/inbox': 'Unified Inbox',
  '/contacts': 'Contacts CRM',
  '/products': 'Product Library',
  '/links': 'Link Manager',
  '/analytics': 'Analytics & Reporting',
  '/notifications': 'Notifications',
  '/accounts': 'Instagram Accounts',
  '/settings': 'Settings',
};

export const Layout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    user,
    logout,
    accounts,
    activeAccountId,
    activeAccount,
    setAccount,
    theme,
    toggleTheme,
    unreadNotifications,
  } = useApp();

  const location = useLocation();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  const pageTitle = PAGE_TITLES[location.pathname] || 'PostQueue V3';
  const accountsNeedingAttention = accounts.filter((a) => a.isActive && a.needsReconnect);

  const sidebarContent = (
    <div className="flex h-full flex-col bg-surface border-r border-border">
      {/* Brand header */}
      <div className="flex h-14 items-center justify-between border-b border-border px-3.5">
        <div className="flex items-center gap-2.5 overflow-hidden">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] bg-accent text-white dark:text-[#101412]">
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2">
              <rect x="4" y="4" width="7" height="7" rx="1.5" />
              <rect x="13" y="4" width="7" height="7" rx="1.5" />
              <rect x="4" y="13" width="7" height="7" rx="1.5" />
              <path d="M13 16.5h7M16.5 13v7" strokeLinecap="round" />
            </svg>
          </div>
          {!collapsed && (
            <div className="min-w-0">
              <div className="truncate text-[14px] font-semibold tracking-tight text-text">
                PostQueue
              </div>
              <div className="text-[11px] text-muted">Marketing OS · V3</div>
            </div>
          )}
        </div>
        <button
          onClick={() => setCollapsed((c) => !c)}
          aria-label="Toggle sidebar"
          className="hidden lg:flex h-7 w-7 items-center justify-center rounded-[6px] text-muted hover:bg-surface2 hover:text-text"
        >
          {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
        </button>
        <button
          onClick={() => setMobileOpen(false)}
          aria-label="Close navigation"
          className="lg:hidden flex h-7 w-7 items-center justify-center rounded-[6px] text-muted hover:bg-surface2"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Account switcher */}
      {!collapsed && (
        <div className="border-b border-border px-3 py-2.5">
          <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
            Instagram Account
          </div>
          <Select
            aria-label="Active Instagram account"
            className="w-full text-[12px]"
            value={String(activeAccountId)}
            onChange={(e) => {
              const v = e.target.value;
              setAccount(v === 'all' ? 'all' : parseInt(v, 10));
            }}
          >
            <option value="all">All Accounts ({accounts.filter((a) => a.isActive).length})</option>
            {accounts
              .filter((a) => a.isActive)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  @{a.username} {a.needsReconnect ? '⚠' : ''}
                </option>
              ))}
          </Select>
        </div>
      )}

      {/* Navigation groups */}
      <nav className="flex-1 space-y-4 overflow-y-auto px-2.5 py-3">
        {NAV_SECTIONS.map((section) => (
          <div key={section.title}>
            {!collapsed && (
              <div className="mb-1 px-2 text-[10px] font-semibold uppercase tracking-wider text-muted">
                {section.title}
              </div>
            )}
            <div className="space-y-0.5">
              {section.items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === '/'}
                  className={({ isActive }) =>
                    cn(
                      'flex items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-[13px] transition-colors duration-150',
                      isActive
                        ? 'bg-accent-subtle text-accent font-medium'
                        : 'text-text2 hover:bg-surface2 hover:text-text',
                      collapsed && 'justify-center px-2'
                    )
                  }
                  title={collapsed ? item.label : undefined}
                >
                  {item.icon}
                  {!collapsed && <span className="truncate">{item.label}</span>}
                </NavLink>
              ))}
            </div>
          </div>
        ))}
      </nav>

      {/* Bottom section */}
      <div className="border-t border-border p-2.5 space-y-0.5">
        <NavLink
          to="/notifications"
          className={({ isActive }) =>
            cn(
              'flex items-center justify-between rounded-[8px] px-2.5 py-1.5 text-[13px] transition-colors',
              isActive
                ? 'bg-accent-subtle text-accent font-medium'
                : 'text-text2 hover:bg-surface2 hover:text-text',
              collapsed && 'justify-center px-2'
            )
          }
        >
          <span className="flex items-center gap-2.5">
            <Bell className="h-4 w-4 stroke-[1.75]" />
            {!collapsed && <span>Notifications</span>}
          </span>
          {!collapsed && unreadNotifications > 0 && (
            <span className="rounded-full bg-accent px-1.5 py-0.2 text-[10px] font-semibold text-white dark:text-[#101412] tabular-nums">
              {unreadNotifications}
            </span>
          )}
        </NavLink>

        <NavLink
          to="/accounts"
          className={({ isActive }) =>
            cn(
              'flex items-center justify-between rounded-[8px] px-2.5 py-1.5 text-[13px] transition-colors',
              isActive
                ? 'bg-accent-subtle text-accent font-medium'
                : 'text-text2 hover:bg-surface2 hover:text-text',
              collapsed && 'justify-center px-2'
            )
          }
        >
          <span className="flex items-center gap-2.5">
            <Instagram className="h-4 w-4 stroke-[1.75]" />
            {!collapsed && <span>Instagram Accounts</span>}
          </span>
          {!collapsed && accountsNeedingAttention.length > 0 && (
            <AlertTriangle className="h-3.5 w-3.5 text-warning" />
          )}
        </NavLink>

        <NavLink
          to="/settings"
          className={({ isActive }) =>
            cn(
              'flex items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-[13px] transition-colors',
              isActive
                ? 'bg-accent-subtle text-accent font-medium'
                : 'text-text2 hover:bg-surface2 hover:text-text',
              collapsed && 'justify-center px-2'
            )
          }
        >
          <Settings className="h-4 w-4 stroke-[1.75]" />
          {!collapsed && <span>Settings</span>}
        </NavLink>

        {!collapsed && (
          <div className="mt-2 flex items-center justify-between rounded-[8px] bg-surface2 px-2.5 py-1.5">
            <div className="min-w-0">
              <div className="truncate text-[12px] font-medium text-text">
                {user?.username || 'admin'}
              </div>
              <div className="text-[10px] text-muted">Workspace Owner</div>
            </div>
            <button
              onClick={() => void logout()}
              title="Sign out"
              className="rounded-[6px] p-1 text-muted hover:bg-surface hover:text-error"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex h-screen overflow-hidden bg-bg text-text">
      {/* Desktop sidebar */}
      <aside
        className={cn(
          'hidden lg:block shrink-0 transition-[width] duration-200',
          collapsed ? 'w-[68px]' : 'w-[240px]'
        )}
      >
        {sidebarContent}
      </aside>

      {/* Mobile slide-over */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="w-[248px] shrink-0">{sidebarContent}</div>
          <div
            className="flex-1 bg-black/40"
            onClick={() => setMobileOpen(false)}
          />
        </div>
      )}

      {/* Main area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-border bg-surface px-4 lg:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileOpen(true)}
              aria-label="Open menu"
              className="lg:hidden rounded-[8px] border border-border p-1.5 text-text2 hover:bg-surface2"
            >
              <Menu className="h-4 w-4" />
            </button>
            <h1 className="truncate text-[16px] font-semibold tracking-tight text-text">
              {pageTitle}
            </h1>
            {activeAccount && (
              <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-border bg-surface2 px-2.5 py-0.5 text-[12px] text-text2">
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    activeAccount.needsReconnect ? 'bg-warning' : 'bg-success'
                  )}
                />
                @{activeAccount.username}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setCmdOpen(true)}
              className="hidden sm:inline-flex h-8 items-center gap-2 rounded-[8px] border border-border bg-surface2 px-2.5 text-[12px] text-muted hover:text-text"
            >
              <Search className="h-3.5 w-3.5" />
              <span>Search…</span>
              <kbd className="rounded border border-border bg-surface px-1 text-[10px]">
                Ctrl+K
              </kbd>
            </button>
            <button
              onClick={() => setCmdOpen(true)}
              aria-label="Search"
              className="sm:hidden flex h-8 w-8 items-center justify-center rounded-[8px] border border-border text-text2 hover:bg-surface2"
            >
              <Search className="h-4 w-4" />
            </button>
            <button
              onClick={toggleTheme}
              aria-label="Toggle theme"
              className="flex h-8 w-8 items-center justify-center rounded-[8px] border border-border text-text2 hover:bg-surface2 hover:text-text"
            >
              {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </button>
            <button
              onClick={() => navigate('/notifications')}
              aria-label="Notifications"
              className="relative flex h-8 w-8 items-center justify-center rounded-[8px] border border-border text-text2 hover:bg-surface2 hover:text-text"
            >
              <Bell className="h-4 w-4" />
              {unreadNotifications > 0 && (
                <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-white dark:text-[#101412] tabular-nums">
                  {unreadNotifications}
                </span>
              )}
            </button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-4 lg:p-6">{children}</main>
      </div>

      <CommandPalette open={cmdOpen} onOpenChange={setCmdOpen} />
    </div>
  );
};
