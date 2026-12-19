export function getStoredToken(): string {
  return localStorage.getItem('pq_token') || '';
}

export function setStoredToken(token: string): void {
  if (token) localStorage.setItem('pq_token', token);
  else localStorage.removeItem('pq_token');
}

export function getStoredAccountId(): number | 'all' {
  const raw = localStorage.getItem('pq_account_id');
  if (!raw || raw === 'all') return 'all';
  const n = parseInt(raw, 10);
  return Number.isNaN(n) ? 'all' : n;
}

export function setStoredAccountId(id: number | 'all'): void {
  localStorage.setItem('pq_account_id', String(id));
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly payload?: Record<string, unknown>
  ) {
    super(message);
  }
}

let activeAccountIdRef: number | 'all' = getStoredAccountId();

export function setActiveApiAccount(id: number | 'all'): void {
  activeAccountIdRef = id;
  setStoredAccountId(id);
}

export function getActiveApiAccount(): number | 'all' {
  return activeAccountIdRef;
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  overrideAccountId?: number | 'all'
): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(init.headers || {});
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const acc = overrideAccountId ?? activeAccountIdRef;
  if (acc && acc !== 'all' && !headers.has('X-Account-ID')) {
    headers.set('X-Account-ID', String(acc));
  }
  if (!(init.body instanceof FormData) && init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  });

  if (res.status === 401) {
    setStoredToken('');
    window.dispatchEvent(new CustomEvent('pq:unauthorized'));
    throw new ApiError('Session expired — please sign in again', 401);
  }

  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();

  if (!res.ok) {
    const msg =
      (typeof data === 'object' && data && (data.error || data.message)) ||
      `Request failed (HTTP ${res.status})`;
    throw new ApiError(
      String(msg),
      res.status,
      typeof data === 'object' && data ? (data as Record<string, unknown>) : undefined
    );
  }
  return data as T;
}

export const api = {
  get: <T>(path: string, acc?: number | 'all') => request<T>(path, { method: 'GET' }, acc),
  post: <T>(path: string, body?: unknown, acc?: number | 'all') =>
    request<T>(
      path,
      {
        method: 'POST',
        body: body instanceof FormData ? body : JSON.stringify(body ?? {}),
      },
      acc
    ),
  put: <T>(path: string, body?: unknown, acc?: number | 'all') =>
    request<T>(path, { method: 'PUT', body: JSON.stringify(body ?? {}) }, acc),
  patch: <T>(path: string, body?: unknown, acc?: number | 'all') =>
    request<T>(path, { method: 'PATCH', body: JSON.stringify(body ?? {}) }, acc),
  delete: <T>(path: string, acc?: number | 'all') =>
    request<T>(path, { method: 'DELETE' }, acc),
};
