import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppProvider, useApp } from './context/AppContext';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { AccountsPage } from './pages/AccountsPage';
import { MediaLibraryPage } from './pages/MediaLibraryPage';
import { SmartSchedulePage } from './pages/SmartSchedulePage';
import { CalendarPage, QueuePage } from './pages/CalendarAndQueuePages';
import { CaptionsPage } from './pages/CaptionsPage';
import { AutomationsPage } from './pages/AutomationsPage';
import { FlowBuilderPage } from './pages/FlowBuilderPage';
import {
  InboxPage,
  ContactsPage,
  MessageTemplatesPage,
} from './pages/InboxAndContactsPages';
import { ProductsPage, LinksPage } from './pages/ProductsAndLinksPages';
import { AnalyticsPage } from './pages/AnalyticsPage';
import {
  NotificationsPage,
  ActivityLogsPage,
  SettingsPage,
} from './pages/SystemPages';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      refetchOnWindowFocus: false,
    },
  },
});

const AppRoutes: React.FC = () => {
  const { isAuthenticated } = useApp();

  if (!isAuthenticated) {
    return <LoginPage />;
  }

  return (
    <Layout>
      <Routes>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/activity" element={<ActivityLogsPage />} />
        <Route path="/media" element={<MediaLibraryPage />} />
        <Route path="/calendar" element={<CalendarPage />} />
        <Route path="/queue" element={<QueuePage />} />
        <Route path="/smart-schedule" element={<SmartSchedulePage />} />
        <Route path="/captions" element={<CaptionsPage />} />
        <Route path="/automations" element={<AutomationsPage />} />
        <Route path="/comment-rules" element={<AutomationsPage defaultFilter="active" />} />
        <Route path="/flow-builder" element={<FlowBuilderPage />} />
        <Route path="/templates" element={<MessageTemplatesPage />} />
        <Route path="/inbox" element={<InboxPage />} />
        <Route path="/contacts" element={<ContactsPage />} />
        <Route path="/products" element={<ProductsPage />} />
        <Route path="/links" element={<LinksPage />} />
        <Route path="/analytics" element={<AnalyticsPage />} />
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/accounts" element={<AccountsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
};

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error.message };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-bg p-6 text-text">
          <div className="max-w-md rounded-[12px] border border-border bg-surface p-6 space-y-3">
            <h2 className="text-[16px] font-semibold">Something went wrong</h2>
            <p className="text-[13px] text-text2">{this.state.message}</p>
            <button
              onClick={() => {
                this.setState({ hasError: false, message: '' });
                window.location.href = '/';
              }}
              className="rounded-[8px] bg-accent px-3.5 py-2 text-[13px] font-medium text-white"
            >
              Return to Dashboard
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function App() {
  return (
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AppProvider>
          <BrowserRouter>
            <AppRoutes />
          </BrowserRouter>
        </AppProvider>
      </QueryClientProvider>
    </AppErrorBoundary>
  );
}

export default App;
