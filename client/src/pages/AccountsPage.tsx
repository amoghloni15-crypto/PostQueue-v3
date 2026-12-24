import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Instagram,
  RefreshCw,
  PauseCircle,
  PlayCircle,
  Plug,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  Unplug,
} from 'lucide-react';
import { useApp, AccountView } from '../context/AppContext';
import { api } from '../lib/api';
import { Badge, Button, Card, EmptyState, Input, Modal } from '../components/ui/Primitives';

export const AccountsPage: React.FC = () => {
  const { accounts, refreshAccounts, toast } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const [deleteTarget, setDeleteTarget] = useState<AccountView | null>(null);
  const [confirmWord, setConfirmWord] = useState('');
  const [connecting, setConnecting] = useState(false);

  const [oauthBanner, setOauthBanner] = useState<{ tone: 'success' | 'error'; text: string } | null>(
    null
  );

  useEffect(() => {
    const oauthStatus = searchParams.get('oauth');
    if (oauthStatus === 'success') {
      const count = parseInt(searchParams.get('count') || '1', 10);
      setOauthBanner({
        tone: 'success',
        text:
          count > 1
            ? `${count} Instagram accounts connected via official Meta Unified Login.`
            : 'Instagram account connected via official Meta Unified Login.',
      });
      refreshAccounts();
      setSearchParams({});
    } else if (oauthStatus === 'error') {
      setOauthBanner({
        tone: 'error',
        text: searchParams.get('message') || 'Meta Unified Login authorization failed.',
      });
      setSearchParams({});
    }
  }, [searchParams, refreshAccounts, setSearchParams]);

  const startOAuth = async (reconnectAccountId?: number) => {
    setConnecting(true);
    try {
      const q = reconnectAccountId ? `?reconnectAccountId=${reconnectAccountId}` : '';
      const res = await api.get<{ ok: boolean; authorizeUrl: string }>(
        `/api/oauth/instagram/start${q}`
      );
      window.location.href = res.authorizeUrl;
    } catch (err) {
      setConnecting(false);
      toast((err as Error).message, 'error');
    }
  };

  const testAccount = async (id: number) => {
    try {
      const res = await api.post<{ ok: boolean; error?: string }>(`/api/accounts/${id}/test`);
      if (res.ok) toast('Connection healthy', 'success');
      else toast(res.error || 'Connection test failed', 'error');
      refreshAccounts();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  const refreshToken = async (id: number) => {
    try {
      const res = await api.post<{ ok: boolean }>(`/api/accounts/${id}/refresh-token`);
      toast(
        res.ok
          ? 'Token verified and active'
          : 'Token verification failed — reconnect required',
        res.ok ? 'success' : 'error'
      );
      refreshAccounts();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  const togglePause = async (
    acc: AccountView,
    patch: { publishing?: boolean; automations?: boolean }
  ) => {
    await api.post(`/api/accounts/${acc.id}/pause`, patch);
    toast('Account activity updated', 'success');
    refreshAccounts();
  };

  const disconnect = async (acc: AccountView) => {
    await api.post(`/api/accounts/${acc.id}/disconnect`);
    toast(`Disconnected @${acc.username}`, 'info');
    refreshAccounts();
  };

  const confirmDelete = async () => {
    if (!deleteTarget || confirmWord !== 'DELETE') return;
    await api.delete(`/api/accounts/${deleteTarget.id}?permanent=true&confirm=DELETE`);
    toast(`Removed @${deleteTarget.username}`, 'info');
    setDeleteTarget(null);
    setConfirmWord('');
    refreshAccounts();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-[20px] font-semibold text-text">Connected Instagram Accounts</h2>
          <p className="text-[13px] text-text2">
            Connect Business or Creator accounts directly through Meta Unified Login — no manual token copying required.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="primary"
            disabled={connecting}
            onClick={() => void startOAuth()}
          >
            <Instagram className="h-4 w-4" />
            {connecting ? 'Redirecting to Meta…' : 'Connect Instagram'}
          </Button>
        </div>
      </div>

      {oauthBanner && (
        <div
          className={`flex items-center gap-2.5 rounded-[10px] border px-4 py-3 text-[13px] ${
            oauthBanner.tone === 'success'
              ? 'border-success/30 bg-success/10 text-success'
              : 'border-error/30 bg-error/10 text-error'
          }`}
        >
          {oauthBanner.tone === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <AlertTriangle className="h-4 w-4 shrink-0" />
          )}
          <span>{oauthBanner.text}</span>
        </div>
      )}

      {accounts.length === 0 ? (
        <EmptyState
          icon={<Instagram className="h-5 w-5" />}
          title="No Instagram accounts connected"
          description="Click Connect Instagram to sign in with Meta Unified Login and select your Business or Creator account."
          action={
            <Button
              variant="primary"
              disabled={connecting}
              onClick={() => void startOAuth()}
            >
              Connect Instagram
            </Button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {accounts.map((acc) => (
            <Card key={acc.id} className="p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-start gap-3.5">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-accent-subtle text-accent">
                    {acc.avatarUrl ? (
                      <img src={acc.avatarUrl} alt={acc.username} className="h-full w-full object-cover" />
                    ) : (
                      <Instagram className="h-5 w-5" />
                    )}
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[15px] font-semibold text-text">{acc.name}</span>
                      <span className="text-[13px] text-text2">@{acc.username}</span>
                      {acc.needsReconnect ? (
                        <Badge tone="warning">Reconnect required ({acc.connectionStatus})</Badge>
                      ) : (
                        <Badge tone="success">Connected</Badge>
                      )}
                      {acc.publishingPaused && <Badge tone="neutral">Publishing paused</Badge>}
                      {acc.automationsPaused && <Badge tone="neutral">Automations paused</Badge>}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted tabular-nums">
                      <span>IG ID: {acc.igUserId}</span>
                      <span>Timezone: {acc.timezone}</span>
                      <span>{acc.scheduledCount} scheduled</span>
                      <span>
                        Token:{' '}
                        {acc.daysUntilExpiry !== null
                          ? acc.daysUntilExpiry > 0
                            ? `Expires in ${acc.daysUntilExpiry}d`
                            : 'Expired'
                          : acc.hasToken
                          ? acc.authMethod === 'unified_login'
                            ? 'System User (Active)'
                            : 'Active'
                          : 'Missing'}
                      </span>
                      <span>
                        Webhooks: {acc.webhookSubscribed ? 'Subscribed' : 'App-level / Pending'}
                      </span>
                    </div>
                    {acc.lastError && (
                      <div className="mt-2 text-[12px] text-error">{acc.lastError}</div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {acc.needsReconnect ? (
                    <Button variant="primary" size="sm" onClick={() => void startOAuth(acc.id)}>
                      <RefreshCw className="h-3.5 w-3.5" />
                      Reconnect Instagram
                    </Button>
                  ) : (
                    <Button variant="secondary" size="sm" onClick={() => void startOAuth(acc.id)}>
                      <RefreshCw className="h-3.5 w-3.5" />
                      Re-authorize
                    </Button>
                  )}
                  <Button variant="secondary" size="sm" onClick={() => void testAccount(acc.id)}>
                    <Plug className="h-3.5 w-3.5" />
                    Test
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => void refreshToken(acc.id)}>
                    <RefreshCw className="h-3.5 w-3.5" />
                    Verify Token
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      void togglePause(acc, {
                        publishing: !acc.publishingPaused,
                        automations: !acc.automationsPaused,
                      })
                    }
                  >
                    {acc.publishingPaused && acc.automationsPaused ? (
                      <>
                        <PlayCircle className="h-3.5 w-3.5" /> Resume
                      </>
                    ) : (
                      <>
                        <PauseCircle className="h-3.5 w-3.5" /> Pause All
                      </>
                    )}
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => void disconnect(acc)}>
                    <Unplug className="h-3.5 w-3.5" />
                    Disconnect
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => {
                      setDeleteTarget(acc);
                      setConfirmWord('');
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* Permanent remove modal */}
      <Modal
        open={Boolean(deleteTarget)}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title={`Remove @${deleteTarget?.username || ''}`}
        description="This permanently deletes the account, scheduled posts, automations, and contacts for this account. Type DELETE to confirm."
      >
        <div className="space-y-3">
          <Input
            value={confirmWord}
            onChange={(e) => setConfirmWord(e.target.value)}
            placeholder="Type DELETE to confirm"
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={confirmWord !== 'DELETE'}
              onClick={() => void confirmDelete()}
            >
              Remove Permanently
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
