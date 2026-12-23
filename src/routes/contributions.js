import { Router } from 'express';
import db from '../db/connection.js';
import { requireAuth } from '../middleware/auth.js';
import { isMember, getPlan, resolveFundId } from '../services/budgetPlanService.js';
import { isFundAdmin } from '../services/fundMembership.js';
const router = Router();
router.use(requireAuth);
const VALID_DATE = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
router.get('/', (req, res, next) => {
  try {
    const fund = resolveFundId(req.query);
    if (fund.mode !== 'fund')
      return res.status(400).json({
        error: 'budget_plan_id es requerido',
      });
    const planId = fund.id;
    if (!isMember(req.user.id, planId))
      return res.status(403).json({
        error: 'No sos miembro de este fondo',
      });
    const rows = db
      .prepare(
        `
      SELECT fc.id, fc.budget_plan_id, fc.user_id, fc.created_by, fc.amount_ars, fc.date, fc.note,
             u.display_name
      FROM fund_contributions fc
      JOIN users u ON u.id = fc.user_id
      WHERE fc.budget_plan_id = ?
      ORDER BY fc.date DESC, fc.id DESC
    `,
      )
      .all(planId);
    res.json(rows);
  } catch (e) {
    next(e);
  }
});
router.post('/', (req, res, next) => {
  try {
    const { amount_ars, date, user_id, note } = req.body || {};
    const fund = resolveFundId(req.body);
    if (fund.mode !== 'fund')
      return res.status(400).json({
        error: 'budget_plan_id es requerido',
      });
    const planId = fund.id;
    if (!isMember(req.user.id, planId))
      return res.status(403).json({
        error: 'No sos miembro de este fondo',
      });
    const plan = getPlan(planId);
    if (!plan)
      return res.status(404).json({
        error: 'Fondo no encontrado',
      });
    if (plan.type !== 'proyecto') {
      return res.status(400).json({
        error: 'Solo los fondos de proyecto reciben aportes',
      });
    }
    if (amount_ars == null || isNaN(Number(amount_ars)) || Number(amount_ars) <= 0) {
      return res.status(400).json({
        error: 'amount_ars debe ser un número mayor a 0',
      });
    }
    if (!VALID_DATE(date))
      return res.status(400).json({
        error: 'date debe ser YYYY-MM-DD',
      });
    let targetUserId = req.user.id;
    if (user_id != null && Number(user_id) !== req.user.id) {
      if (!isFundAdmin(req.user.id, planId)) {
        return res.status(403).json({
          error: 'Solo un admin del fondo puede registrar aportes a nombre de otro',
        });
      }
      if (!isMember(Number(user_id), planId)) {
        return res.status(400).json({
          error: 'El usuario indicado no es miembro del fondo',
        });
      }
      targetUserId = Number(user_id);
    }
    const id = db
      .prepare(
        `
      INSERT INTO fund_contributions (budget_plan_id, user_id, created_by, amount_ars, date, note)
      VALUES (?, ?, ?, ?, ?, ?)
    `,
      )
      .run(planId, targetUserId, req.user.id, Number(amount_ars), date, note || null).lastInsertRowid;
    res.status(201).json(db.prepare('SELECT * FROM fund_contributions WHERE id = ?').get(id));
  } catch (e) {
    next(e);
  }
});
router.patch('/:id', (req, res, next) => {
  try {
    const c = db.prepare('SELECT * FROM fund_contributions WHERE id = ?').get(req.params.id);
    if (!c || !isMember(req.user.id, c.budget_plan_id))
      return res.status(404).json({
        error: 'Aporte no encontrado',
      });
    const admin = isFundAdmin(req.user.id, c.budget_plan_id);
    if (c.created_by !== req.user.id && !admin) {
      return res.status(403).json({
        error: 'Solo el autor del aporte o un admin del fondo pueden editarlo',
      });
    }
    const { amount_ars, date, note, user_id } = req.body || {};
    const updates = [],
      vals = [];
    if (amount_ars !== undefined) {
      if (isNaN(Number(amount_ars)) || Number(amount_ars) <= 0) {
        return res.status(400).json({
          error: 'amount_ars debe ser un número mayor a 0',
        });
      }
      updates.push('amount_ars = ?');
      vals.push(Number(amount_ars));
    }
    if (date !== undefined) {
      if (!VALID_DATE(date))
        return res.status(400).json({
          error: 'date debe ser YYYY-MM-DD',
        });
      updates.push('date = ?');
      vals.push(date);
    }
    if (note !== undefined) {
      updates.push('note = ?');
      vals.push(note || null);
    }
    if (user_id !== undefined) {
      if (!admin) {
        return res.status(403).json({
          error: 'Solo un admin del fondo puede reasignar el aporte',
        });
      }
      if (!isMember(Number(user_id), c.budget_plan_id)) {
        return res.status(400).json({
          error: 'El usuario indicado no es miembro del fondo',
        });
      }
      updates.push('user_id = ?');
      vals.push(Number(user_id));
    }
    if (!updates.length)
      return res.status(400).json({
        error: 'Nada que actualizar',
      });
    db.prepare(`UPDATE fund_contributions SET ${updates.join(', ')} WHERE id = ?`).run(...vals, c.id);
    res.json(db.prepare('SELECT * FROM fund_contributions WHERE id = ?').get(c.id));
  } catch (e) {
    next(e);
  }
});
router.delete('/:id', (req, res, next) => {
  try {
    const c = db.prepare('SELECT * FROM fund_contributions WHERE id = ?').get(req.params.id);
    if (!c || !isMember(req.user.id, c.budget_plan_id))
      return res.status(404).json({
        error: 'Aporte no encontrado',
      });
    if (c.created_by !== req.user.id && !isFundAdmin(req.user.id, c.budget_plan_id)) {
      return res.status(403).json({
        error: 'Solo el autor del aporte o un admin del fondo pueden borrarlo',
      });
    }
    db.prepare('DELETE FROM fund_contributions WHERE id = ?').run(c.id);
    res.json({
      ok: true,
    });
  } catch (e) {
    next(e);
  }
});
export default router;
