import { Router } from 'express';
import db from '../db/connection.js';
import { requireAuth } from '../middleware/auth.js';
const router = Router();
const DEMO_TOKEN = 'demo';
function publicUser(id) {
  const u = db.prepare('SELECT id, username, display_name, role FROM users WHERE id = ?').get(id);
  return { id: u.id, username: u.username, displayName: u.display_name, role: u.role || 'user' };
}
router.post('/session', requireAuth, (req, res) => {
  res.json({ token: DEMO_TOKEN, user: publicUser(req.user.id) });
});
router.get('/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user.id) });
});
export default router;
