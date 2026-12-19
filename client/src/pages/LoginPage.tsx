import React, { useState } from 'react';
import { Lock } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { Button, Card, Input } from '../components/ui/Primitives';

export const LoginPage: React.FC = () => {
  const { login } = useApp();
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await login(username, password);
    } catch (err) {
      setError((err as Error).message || 'Invalid credentials');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-bg px-4">
      <Card className="w-full max-w-[380px] p-7">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-accent text-white dark:text-[#101412]">
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2">
              <rect x="4" y="4" width="7" height="7" rx="1.5" />
              <rect x="13" y="4" width="7" height="7" rx="1.5" />
              <rect x="4" y="13" width="7" height="7" rx="1.5" />
              <path d="M13 16.5h7M16.5 13v7" strokeLinecap="round" />
            </svg>
          </div>
          <div>
            <div className="text-[17px] font-semibold tracking-tight text-text">PostQueue V3</div>
            <div className="text-[12px] text-text2">Instagram Scheduling &amp; Automation</div>
          </div>
        </div>

        <form onSubmit={onSubmit} className="space-y-4">
          {error && (
            <div className="rounded-[8px] border border-error/25 bg-error/10 px-3 py-2 text-[12px] text-error">
              {error}
            </div>
          )}
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-text2">Username</label>
            <Input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-text2">Password</label>
            <Input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              placeholder="••••••••"
              required
            />
          </div>
          <Button type="submit" variant="primary" className="w-full" disabled={loading}>
            <Lock className="h-3.5 w-3.5" />
            {loading ? 'Signing in…' : 'Sign In'}
          </Button>
        </form>
      </Card>
    </div>
  );
};
