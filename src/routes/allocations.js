import { Router } from 'express';
import db from '../db/connection.js';
import { requireAuth } from '../middleware/auth.js';
import { getPlan, isMember, allocationFor, userIncomeForMonth } from '../services/budgetPlanService.js';
const router = Router();
router.use(requireAuth);
const VALID_MONTH = (s) => typeof s === 'string' && /^\d{4}-\d{2}$/.test(s);
router.get('/', (req, res, next) => {
  try {
    const uid = req.user.id;
    const monthKey = req.query.month || new Date().toISOString().slice(0, 7);
    if (!VALID_MONTH(monthKey))
      return res.status(400).json({
        error: 'month debe ser YYYY-MM',
      });
    const planRows = db
      .prepare(
        `
      SELECT DISTINCT ia.budget_plan_id, bp.name
      FROM income_allocations ia
      JOIN budget_plans bp ON bp.id = ia.budget_plan_id
      WHERE ia.user_id = ?
    `,
      )
      .all(uid);
    const allocations = [];
    let asignado = 0;
    for (const r of planRows) {
      const amount = allocationFor(uid, r.budget_plan_id, monthKey);
      const hasOverride = db
        .prepare(
          `
        SELECT 1 FROM income_allocations WHERE user_id = ? AND budget_plan_id = ? AND month_key = ? LIMIT 1
      `,
        )
        .get(uid, r.budget_plan_id, monthKey);
      allocations.push({
        budget_plan_id: r.budget_plan_id,
        name: r.name,
        amount_ars: amount,
        source: hasOverride ? 'override' : 'template',
      });
      asignado += amount;
    }
    const ingreso = userIncomeForMonth(uid, monthKey);
    const remaining = ingreso - asignado;
    res.json({
      month: monthKey,
      ingreso_ars: ingreso,
      asignado_ars: asignado,
      remaining_ars: remaining,
      over_allocated: remaining < 0,
      default_plan_id: null,
      allocations,
      ahorro: null,
    });
  } catch (e) {
    next(e);
  }
});
router.put('/', (req, res, next) => {
  try {
    const { budget_plan_id, amount_ars, month_key } = req.body || {};
    const kind = (req.body && req.body.kind) || 'amount';
    if (kind !== 'amount') {
      return res.status(400).json({
        error: "kind debe ser 'amount' (el % de ingreso llega en una fase futura)",
      });
    }
    const planId = Number(budget_plan_id);
    if (!Number.isInteger(planId) || planId <= 0) {
      return res.status(400).json({
        error: 'budget_plan_id es requerido y debe ser un entero positivo',
      });
    }
    if (amount_ars == null || isNaN(Number(amount_ars)) || Number(amount_ars) < 0) {
      return res.status(400).json({
        error: 'amount_ars debe ser un número mayor o igual a 0',
      });
    }
    if (!isMember(req.user.id, planId))
      return res.status(404).json({
        error: 'Fondo no encontrado',
      });
    const plan = getPlan(planId);
    if (!plan)
      return res.status(404).json({
        error: 'Fondo no encontrado',
      });
    if (plan.type === 'proyecto') {
      return res.status(400).json({
        error: 'La asignación es solo para fondos recurrentes; los de proyecto usan aportes',
      });
    }
    let mk = null;
    if (month_key != null && month_key !== '') {
      if (!VALID_MONTH(month_key))
        return res.status(400).json({
          error: 'month_key debe ser YYYY-MM',
        });
      mk = month_key;
    }
    const amount = Number(amount_ars);
    const saved = db.transaction(() => {
      const existing =
        mk == null
          ? db
              .prepare(
                `
            SELECT id FROM income_allocations
            WHERE user_id = ? AND budget_plan_id = ? AND month_key IS NULL
          `,
              )
              .get(req.user.id, planId)
          : db
              .prepare(
                `
            SELECT id FROM income_allocations
            WHERE user_id = ? AND budget_plan_id = ? AND month_key = ?
          `,
              )
              .get(req.user.id, planId, mk);
      if (existing) {
        db.prepare('UPDATE income_allocations SET amount_ars = ?, kind = ? WHERE id = ?').run(
          amount,
          'amount',
          existing.id,
        );
        return existing.id;
      }
      return db
        .prepare(
          `
        INSERT INTO income_allocations (user_id, budget_plan_id, kind, amount_ars, month_key)
        VALUES (?, ?, 'amount', ?, ?)
      `,
        )
        .run(req.user.id, planId, amount, mk).lastInsertRowid;
    })();
    const row = db.prepare('SELECT * FROM income_allocations WHERE id = ?').get(saved);
    res.status(201).json(row);
  } catch (e) {
    next(e);
  }
});
router.delete('/:id', (req, res, next) => {
  try {
    const row = db
      .prepare('SELECT * FROM income_allocations WHERE id = ? AND user_id = ?')
      .get(req.params.id, req.user.id);
    if (!row)
      return res.status(404).json({
        error: 'No encontrada o sin permisos',
      });
    db.prepare('DELETE FROM income_allocations WHERE id = ?').run(row.id);
    res.json({
      ok: true,
    });
  } catch (e) {
    next(e);
  }
});
export default router;
