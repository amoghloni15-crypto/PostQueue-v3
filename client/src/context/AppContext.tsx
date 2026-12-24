import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api,
  getActiveApiAccount,
  getStoredToken,
  setActiveApiAccount,
  setStoredToken,
} from '../lib/api';

export interface AccountView {
  id: number;
  name: string;
  username: string;
  igUserId: string;
  accountType: string;
  authMethod?: string | null;
  avatarUrl: string | null;
  timezone: string;
  connectionStatus: string;
  publishingPaused: boolean;
  automationsPaused: boolean;
  isActive: boolean;
  dailyPublishLimit: number;
  webhookSubscribed: boolean;
  webhookFields: string[];
  lastSyncedAt: string | null;
  lastError: string | null;
  hasToken: boolean;
  tokenExpiresAt: string | null;
  daysUntilExpiry: number | null;
  needsReconnect: boolean;
  scheduledCount: number;
  permissions: Array<{ scope: string; granted: boolean }>;
}

export interface ToastItem {
  id: string;
  message: string;
  tone: 'success' | 'error' | 'info';
}

interface AppContextValue {
  isAuthenticated: boolean;
  user: { username: string; role: string } | null;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  accounts: AccountView[];
  activeAccountId: number | 'all';
  activeAccount: AccountView | null;
  resolvedAccountId: number | null;
  setAccount: (id: number | 'all') => void;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  toast: (message: string, tone?: 'success' | 'error' | 'info') => void;
  unreadNotifications: number;
  refreshAccounts: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const qc = useQueryClient();
  const [token, setToken] = useState<string>(() => getStoredToken());
  const [user, setUser] = useState<{ username: string; role: string } | null>(null);
  const [activeAccountId, setActiveAccountIdState] = useState<number | 'all'>(() =>
    getActiveApiAccount()
  );
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    (localStorage.getItem('pq_theme') as 'light' | 'dark') || 'light'
  );
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    localStorage.setItem('pq_theme', theme);
  }, [theme]);

  useEffect(() => {
    const handler = () => {
      setToken('');
      setUser(null);
    };
    window.addEventListener('pq:unauthorized', handler);
    return () => window.removeEventListener('pq:unauthorized', handler);
  }, []);

  const toast = useCallback(
    (message: string, tone: 'success' | 'error' | 'info' = 'info') => {
      const id = Math.random().toString(36).slice(2);
      setToasts((prev) => [...prev, { id, message, tone }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3600);
    },
    []
  );

  // Verify session on load
  useQuery({
    queryKey: ['auth-me', token],
    enabled: Boolean(token),
    queryFn: async () => {
      const res = await api.get<{ ok: boolean; user: { username: string; role: string } }>(
        '/api/auth/me'
      );
      setUser(res.user);
      return res.user;
    },
    retry: false,
  });

  const accountsQuery = useQuery({
    queryKey: ['accounts'],
    enabled: Boolean(token),
    queryFn: () => api.get<AccountView[]>('/api/accounts'),
  });

  const notifQuery = useQuery({
    queryKey: ['notifications-count'],
    enabled: Boolean(token),
    queryFn: () => api.get<{ unreadCount: number }>('/api/notifications?unreadOnly=true'),
    refetchInterval: 20_000,
  });

  const accounts = accountsQuery.data || [];

  // Keep selected account valid
  useEffect(() => {
    if (!accounts.length) return;
    if (
      activeAccountId !== 'all' &&
      !accounts.some((a) => a.id === activeAccountId)
    ) {
      const firstActive = accounts.find((a) => a.isActive) || accounts[0];
      setActiveAccountIdState(firstActive.id);
      setActiveApiAccount(firstActive.id);
    }
  }, [accounts, activeAccountId]);

  const setAccount = useCallback(
    (id: number | 'all') => {
      setActiveAccountIdState(id);
      setActiveApiAccount(id);
      void qc.invalidateQueries();
    },
    [qc]
  );

  const login = async (username: string, password: string) => {
    const res = await api.post<{ ok: boolean; token: string; username: string; role: string }>(
      '/api/auth/login',
      { username, password }
    );
    setStoredToken(res.token);
    setToken(res.token);
    setUser({ username: res.username, role: res.role });
    await qc.invalidateQueries();
  };

  const logout = async () => {
    try {
      await api.post('/api/auth/logout');
    } catch {
      // ignore
    }
    setStoredToken('');
    setToken('');
    setUser(null);
    qc.clear();
  };

  const activeAccount =
    activeAccountId === 'all'
      ? null
      : accounts.find((a) => a.id === activeAccountId) || null;

  const resolvedAccountId =
    activeAccountId === 'all'
      ? accounts.find((a) => a.isActive)?.id || accounts[0]?.id || null
      : activeAccountId;

  return (
    <AppContext.Provider
      value={{
        isAuthenticated: Boolean(token),
        user,
        login,
        logout,
        accounts,
        activeAccountId,
        activeAccount,
        resolvedAccountId,
        setAccount,
        theme,
        toggleTheme: () => setTheme((t) => (t === 'light' ? 'dark' : 'light')),
        toast,
        unreadNotifications: notifQuery.data?.unreadCount || 0,
        refreshAccounts: () => void qc.invalidateQueries({ queryKey: ['accounts'] }),
      }}
    >
      {children}
      {/* Toast viewport */}
      <div className="fixed bottom-4 right-4 z-[100] flex flex-col gap-2 pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="pointer-events-auto flex items-center gap-2 rounded-[10px] border border-border bg-surface px-3.5 py-2.5 text-[13px] font-medium text-text shadow-md"
          >
            <span
              className={
                t.tone === 'error'
                  ? 'h-2 w-2 rounded-full bg-error'
                  : t.tone === 'success'
                  ? 'h-2 w-2 rounded-full bg-success'
                  : 'h-2 w-2 rounded-full bg-accent'
              }
            />
            {t.message}
          </div>
        ))}
      </div>
    </AppContext.Provider>
  );
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
