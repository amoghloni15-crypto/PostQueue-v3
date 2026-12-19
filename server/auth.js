// server/auth.js — PostQueue v2
// Unchanged authentication. JWT stays auth-only (no activeProfileId).
// requireProfile middleware added — validates X-Profile-ID header separately.

'use strict';

const jwt    = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const db     = require('./db');

const JWT_SECRET  = process.env.JWT_SECRET || 'CHANGE_ME_IN_PRODUCTION_USE_RANDOM_64_CHARS';
const JWT_EXPIRES = '30d';

// ---------------------------------------------------------------------------
// Bootstrap — only runs when no password hash exists (first boot)
// NEVER overwrites an existing production password
// ---------------------------------------------------------------------------

function ensureDefaultAdmin() {
  const existing = db.getSetting('admin_password_hash');
  if (!existing) {
    const defaultPass = process.env.ADMIN_PASSWORD || 'postqueue2024';
    const hash        = bcrypt.hashSync(defaultPass, 12);
    db.setSetting('admin_password_hash', hash);
    db.setSetting('admin_username', process.env.ADMIN_USERNAME || 'admin');
    console.warn('Default admin credentials set. Change via Settings > Change Password.');
  }
}

// ---------------------------------------------------------------------------
// Token helpers
// ---------------------------------------------------------------------------

function createToken(username) {
  return jwt.sign({ username, type: 'user' }, JWT_SECRET, { expiresIn: JWT_EXPIRES });
}

// ---------------------------------------------------------------------------
// Login handler
// ---------------------------------------------------------------------------

function loginHandler(req, res) {
  const { username, password } = req.body || {};
  const storedUser = db.getSetting('admin_username') || 'admin';
  const storedHash = db.getSetting('admin_password_hash');

  if (!username || !password)
    return res.status(400).json({ ok: false, error: 'Username and password required' });
  if (username !== storedUser)
    return res.status(401).json({ ok: false, error: 'Invalid credentials' });
  if (!storedHash || !bcrypt.compareSync(password, storedHash))
    return res.status(401).json({ ok: false, error: 'Invalid credentials' });

  res.json({ ok: true, token: createToken(username), username });
}

// ---------------------------------------------------------------------------
// Change password handler
// ---------------------------------------------------------------------------

function changePasswordHandler(req, res) {
  const { currentPassword, newPassword } = req.body || {};
  const storedHash = db.getSetting('admin_password_hash');

  if (!currentPassword || !newPassword)
    return res.status(400).json({ ok: false, error: 'Both passwords required' });
  if (newPassword.length < 8)
    return res.status(400).json({ ok: false, error: 'New password must be at least 8 characters' });
  if (!storedHash || !bcrypt.compareSync(currentPassword, storedHash))
    return res.status(401).json({ ok: false, error: 'Current password incorrect' });

  db.setSetting('admin_password_hash', bcrypt.hashSync(newPassword, 12));
  res.json({ ok: true, message: 'Password updated' });
}

// ---------------------------------------------------------------------------
// requireAuth middleware — validates JWT or API key
// ---------------------------------------------------------------------------

function requireAuth(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (apiKey) {
    const stored = db.getSetting('api_key');
    if (stored && apiKey === stored) return next();
    return res.status(401).json({ ok: false, error: 'Invalid API key' });
  }

  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer '))
    return res.status(401).json({ ok: false, error: 'Authentication required' });

  try {
    req.user = jwt.verify(header.slice(7), JWT_SECRET);
    next();
  } catch (_) {
    res.status(401).json({ ok: false, error: 'Token expired or invalid — please log in again' });
  }
}

// ---------------------------------------------------------------------------
// requireProfile middleware — validates X-Profile-ID header
// Run AFTER requireAuth on all profile-scoped routes.
// The header only controls what the user sees — it NEVER determines
// which Instagram account a background job posts to.
// ---------------------------------------------------------------------------

function requireProfile(req, res, next) {
  const profileId = parseInt(req.headers['x-profile-id'], 10);
  if (!profileId || isNaN(profileId))
    return res.status(400).json({ ok: false, error: 'X-Profile-ID header required' });

  const profile = db.profiles.getById(profileId);
  if (!profile || !profile.is_active)
    return res.status(403).json({ ok: false, error: 'Profile not found or inactive' });

  // For now: single-admin has access to all profiles.
  // Future: add user→profile permission table check here.
  req.profile   = profile;
  req.profileId = profileId;
  next();
}

module.exports = {
  ensureDefaultAdmin,
  loginHandler,
  changePasswordHandler,
  requireAuth,
  requireProfile,
};
