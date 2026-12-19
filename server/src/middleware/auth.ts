import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { SqliteDatabase } from '../db/sqliteCompat';
import { config } from '../config/env';

export interface AuthUser {
  id: number;
  username: string;
  role: string;
  workspaceId: number;
}

export interface AccountRow {
  id: number;
  workspace_id: number;
  name: string;
  username: string;
  ig_user_id: string;
  ig_graph_id: string | null;
  account_type: string;
  avatar_url: string | null;
  timezone: string;
  connection_status: string;
  publishing_paused: number;
  automations_paused: number;
  is_active: number;
  daily_publish_limit: number;
  webhook_subscribed: number;
  webhook_fields_json: string;
  last_synced_at: string | null;
  last_error: string | null;
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
  account?: AccountRow;
  accountId?: number;
  rawBody?: Buffer;
}

export const SESSION_COOKIE_NAME = 'pq_session';

export function signSessionToken(user: AuthUser): string {
  return jwt.sign(
    {
      sub: user.id,
      username: user.username,
      role: user.role,
      workspaceId: user.workspaceId,
      type: 'user',
    },
    config.jwtSecret,
    { expiresIn: '30d' }
  );
}

export function createAuthMiddleware(db: SqliteDatabase) {
  function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
    const apiKey = req.headers['x-api-key'];
    if (typeof apiKey === 'string' && apiKey) {
      const stored = db
        .prepare("SELECT value FROM application_settings WHERE key = 'api_key'")
        .get() as { value: string } | undefined;
      if (stored && stored.value === apiKey) {
        const owner = db
          .prepare('SELECT id, username, role FROM users ORDER BY id ASC LIMIT 1')
          .get() as { id: number; username: string; role: string } | undefined;
        req.user = {
          id: owner?.id || 1,
          username: owner?.username || 'admin',
          role: owner?.role || 'owner',
          workspaceId: 1,
        };
        next();
        return;
      }
      res.status(401).json({ ok: false, error: 'Invalid API key' });
      return;
    }

    let token: string | undefined;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7);
    } else if (req.cookies && typeof req.cookies[SESSION_COOKIE_NAME] === 'string') {
      token = req.cookies[SESSION_COOKIE_NAME];
    }

    if (!token) {
      res.status(401).json({ ok: false, error: 'Authentication required' });
      return;
    }

    try {
      const decoded = jwt.verify(token, config.jwtSecret) as {
        sub?: number;
        username?: string;
        role?: string;
        workspaceId?: number;
      };
      req.user = {
        id: Number(decoded.sub || 1),
        username: decoded.username || 'admin',
        role: decoded.role || 'owner',
        workspaceId: decoded.workspaceId || 1,
      };
      next();
    } catch {
      res.status(401).json({ ok: false, error: 'Session expired or invalid' });
    }
  }

  function requireAccount(req: AuthedRequest, res: Response, next: NextFunction): void {
    const rawId =
      req.headers['x-account-id'] ||
      req.headers['x-profile-id'] ||
      (typeof req.query.accountId === 'string' ? req.query.accountId : undefined);

    const accountId = parseInt(String(rawId || ''), 10);
    if (!accountId || Number.isNaN(accountId)) {
      res.status(400).json({ ok: false, error: 'X-Account-ID header is required' });
      return;
    }

    const account = db
      .prepare('SELECT * FROM instagram_accounts WHERE id = ?')
      .get(accountId) as AccountRow | undefined;

    if (!account || !account.is_active) {
      res.status(403).json({ ok: false, error: 'Instagram account not found or inactive' });
      return;
    }

    req.account = account;
    req.accountId = account.id;
    next();
  }

  return { requireAuth, requireAccount };
}

export function writeAuditLog(
  db: SqliteDatabase,
  entry: {
    userId?: number | null;
    accountId?: number | null;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    details?: Record<string, unknown>;
    ipAddress?: string | null;
  }
): void {
  try {
    db.prepare(
      `INSERT INTO audit_logs (user_id, account_id, action, resource_type, resource_id, details_json, ip_address)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      entry.userId ?? null,
      entry.accountId ?? null,
      entry.action,
      entry.resourceType,
      entry.resourceId ?? null,
      JSON.stringify(entry.details || {}),
      entry.ipAddress ?? null
    );
  } catch {
    // Non-fatal audit write
  }
}
