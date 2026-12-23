import db from '../db/connection.js';
import { readScopeSql } from '../services/readScope.js';
import { DEMO_USER } from '../db/seed.js';

let cachedDemoUser = null;

export function demoUser() {
  if (cachedDemoUser) return cachedDemoUser;
  const row = db
    .prepare('SELECT id, username, display_name, role FROM users WHERE username = ?')
    .get(DEMO_USER.username);
  if (!row) return null;
  cachedDemoUser = Object.freeze({
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
  });
  return cachedDemoUser;
}

// Demo: no login. Every request runs as the single demo user created by the seed.
export function requireAuth(req, res, next) {
  const user = demoUser();
  if (!user) return res.status(503).json({ error: 'El usuario demo todavía no está listo' });
  req.user = { ...user };
  req.sessionId = null;
  next();
}

export function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({
      error: 'Solo un administrador puede operar admin',
    });
  }
  next();
}

export function visibilityFilter(userId, alias = '') {
  return readScopeSql(userId, alias);
}
