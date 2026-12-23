import { Router } from 'express';
import db from '../db/connection.js';
import { requireAuth } from '../middleware/auth.js';
import * as fm from '../services/fundMembership.js';
const router = Router();
router.use(requireAuth);
const VALID_DATE = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const ID_RE = /^[1-9]\d{0,15}$/;
function sendFundError(res, next, e) {
  if (e instanceof fm.FundError)
    return res.status(e.status).json({
      error: e.code,
      ...e.extra,
    });
  return next(e);
}
function ids(req, res, ...names) {
  const out = [];
  for (const n of names) {
    if (!ID_RE.test(String(req.params[n]))) {
      res.status(404).json({
        error: 'not_found',
      });
      return null;
    }
    out.push(Number(req.params[n]));
  }
  return out;
}
router.get('/', (req, res) => {
  const rows = db
    .prepare(
      `
    SELECT bp.id, bp.name, bp.owner_id, bp.created_at,
           bp.type, bp.start_date, bp.end_date,
           bm.is_default, bm.role,
           (SELECT COUNT(*) FROM budget_members x WHERE x.budget_plan_id = bp.id) AS member_count
    FROM budget_plans bp
    JOIN budget_members bm ON bm.budget_plan_id = bp.id AND bm.user_id = ?
    ORDER BY bp.name ASC
  `,
    )
    .all(req.user.id);
  res.json(
    rows.map((r) => ({
      ...r,
      role: fm.normalizeRole(r.role),
    })),
  );
});
router.post('/', (req, res, next) => {
  try {
    const { name, type = 'recurrente', start_date, end_date } = req.body || {};
    if (!name || !String(name).trim())
      return res.status(400).json({
        error: 'name es requerido',
      });
    if (type !== 'recurrente' && type !== 'proyecto') {
      return res.status(400).json({
        error: "type debe ser 'recurrente' o 'proyecto'",
      });
    }
    let sd = null,
      ed = null;
    if (type === 'proyecto') {
      if (!VALID_DATE(start_date) || !VALID_DATE(end_date)) {
        return res.status(400).json({
          error: 'Un fondo de proyecto requiere start_date y end_date (YYYY-MM-DD)',
        });
      }
      if (start_date > end_date) {
        return res.status(400).json({
          error: 'start_date debe ser anterior o igual a end_date',
        });
      }
      sd = start_date;
      ed = end_date;
    }
    const planId = fm.createFund(req.user.id, {
      name: String(name).trim(),
      type,
      start_date: sd,
      end_date: ed,
    });
    const plan = db.prepare('SELECT * FROM budget_plans WHERE id = ?').get(planId);
    res.status(201).json({
      ...plan,
      is_default: 0,
      is_savings: 0,
      role: 'admin',
    });
  } catch (e) {
    next(e);
  }
});
router.patch('/:id', (req, res, next) => {
  try {
    const p = ids(req, res, 'id');
    if (!p) return;
    fm.assertCanEditFund(req.user.id, p[0]);
    const plan = db.prepare('SELECT * FROM budget_plans WHERE id = ?').get(p[0]);
    const { name, start_date, end_date } = req.body || {};
    const updates = [],
      vals = [];
    if (name !== undefined) {
      if (!String(name).trim())
        return res.status(400).json({
          error: 'name no puede ser vacío',
        });
      updates.push('name = ?');
      vals.push(String(name).trim());
    }
    if (start_date !== undefined || end_date !== undefined) {
      if (plan.type !== 'proyecto') {
        return res.status(400).json({
          error: 'Solo los fondos de proyecto tienen fechas',
        });
      }
      const sd = start_date !== undefined ? start_date : plan.start_date;
      const ed = end_date !== undefined ? end_date : plan.end_date;
      if (!VALID_DATE(sd) || !VALID_DATE(ed)) {
        return res.status(400).json({
          error: 'start_date/end_date deben ser YYYY-MM-DD',
        });
      }
      if (sd > ed)
        return res.status(400).json({
          error: 'start_date debe ser anterior o igual a end_date',
        });
      updates.push('start_date = ?', 'end_date = ?');
      vals.push(sd, ed);
    }
    if (!updates.length)
      return res.status(400).json({
        error: 'Nada que actualizar',
      });
    db.prepare(`UPDATE budget_plans SET ${updates.join(', ')} WHERE id = ?`).run(...vals, plan.id);
    res.json(db.prepare('SELECT * FROM budget_plans WHERE id = ?').get(plan.id));
  } catch (e) {
    sendFundError(res, next, e);
  }
});
router.get('/:id/members', (req, res, next) => {
  try {
    const p = ids(req, res, 'id');
    if (!p) return;
    res.json(fm.listMembers(req.user.id, p[0]));
  } catch (e) {
    sendFundError(res, next, e);
  }
});
router.post('/:id/members', (req, res) =>
  res.status(410).json({
    error: 'use_invitations',
  }),
);
router.patch('/:id/members/:userId', (req, res, next) => {
  try {
    const p = ids(req, res, 'id', 'userId');
    if (!p) return;
    res.json(fm.changeRole(req.user.id, p[0], p[1], req.body?.role));
  } catch (e) {
    sendFundError(res, next, e);
  }
});
router.delete('/:id/members/:userId', (req, res, next) => {
  try {
    const p = ids(req, res, 'id', 'userId');
    if (!p) return;
    res.json(fm.removeMember(req.user.id, p[0], p[1]));
  } catch (e) {
    sendFundError(res, next, e);
  }
});
router.post('/:id/leave', (req, res, next) => {
  try {
    const p = ids(req, res, 'id');
    if (!p) return;
    res.json(fm.leave(req.user.id, p[0]));
  } catch (e) {
    sendFundError(res, next, e);
  }
});
router.get('/:id/invitations', (req, res, next) => {
  try {
    const p = ids(req, res, 'id');
    if (!p) return;
    res.json(fm.listFundInvitations(req.user.id, p[0]));
  } catch (e) {
    sendFundError(res, next, e);
  }
});
router.post('/:id/invitations', (req, res, next) => {
  try {
    const p = ids(req, res, 'id');
    if (!p) return;
    const { email, role } = req.body || {};
    const out = fm.invite(req.user.id, p[0], {
      email,
      role,
    });
    res.status(201).json(out.public);
  } catch (e) {
    sendFundError(res, next, e);
  }
});
router.delete('/:id/invitations/:invId', (req, res, next) => {
  try {
    const p = ids(req, res, 'id', 'invId');
    if (!p) return;
    res.json(fm.revoke(req.user.id, p[0], p[1]));
  } catch (e) {
    sendFundError(res, next, e);
  }
});
router.delete('/:id', (req, res, next) => {
  try {
    const p = ids(req, res, 'id');
    if (!p) return;
    res.json(fm.deleteFund(req.user.id, p[0]));
  } catch (e) {
    sendFundError(res, next, e);
  }
});
export default router;
