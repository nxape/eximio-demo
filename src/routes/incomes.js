import { Router } from 'express';
import db from '../db/connection.js';
import { requireAuth } from '../middleware/auth.js';
import { userIncomeForMonth } from '../services/budgetPlanService.js';
const router = Router();
router.use(requireAuth);
router.get('/', (req, res) => {
  const uid = req.user.id;
  const monthKey = req.query.month || new Date().toISOString().slice(0, 7);
  const incomes = db
    .prepare(
      `
    SELECT * FROM incomes
    WHERE owner_id = ? AND month_key = ?
    ORDER BY created_at DESC
  `,
    )
    .all(uid, monthKey);
  res.json({
    month: monthKey,
    incomes,
    total_ars: userIncomeForMonth(uid, monthKey),
  });
});
router.post('/extra', (req, res, next) => {
  try {
    const { name, amount_ars, month_key } = req.body || {};
    if (amount_ars == null || isNaN(Number(amount_ars))) {
      return res.status(400).json({
        error: 'amount_ars es requerido y numérico',
      });
    }
    const mk = month_key || new Date().toISOString().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(mk))
      return res.status(400).json({
        error: 'month_key debe ser YYYY-MM',
      });
    const id = db
      .prepare(
        `
      INSERT INTO incomes (owner_id, visibility, date, description, amount_ars, is_default, month_key, name)
      VALUES (?, 'private', ?, ?, ?, 0, ?, ?)
    `,
      )
      .run(
        req.user.id,
        `${mk}-01`,
        name || 'Ingreso extra',
        Number(amount_ars),
        mk,
        name || 'Ingreso extra',
      ).lastInsertRowid;
    res.status(201).json(db.prepare('SELECT * FROM incomes WHERE id = ?').get(id));
  } catch (e) {
    next(e);
  }
});
router.patch('/:id', (req, res, next) => {
  try {
    const inc = db.prepare('SELECT * FROM incomes WHERE id = ? AND owner_id = ?').get(req.params.id, req.user.id);
    if (!inc)
      return res.status(404).json({
        error: 'No encontrado o sin permisos',
      });
    const fields = ['name', 'amount_ars', 'month_key', 'description'];
    const updates = [],
      vals = [];
    for (const f of fields) {
      if (req.body[f] !== undefined) {
        updates.push(`${f} = ?`);
        vals.push(req.body[f]);
      }
    }
    if (!updates.length)
      return res.status(400).json({
        error: 'Nada que actualizar',
      });
    db.prepare(`UPDATE incomes SET ${updates.join(', ')} WHERE id = ?`).run(...vals, inc.id);
    res.json(db.prepare('SELECT * FROM incomes WHERE id = ?').get(inc.id));
  } catch (e) {
    next(e);
  }
});
router.delete('/:id', (req, res, next) => {
  try {
    const inc = db.prepare('SELECT * FROM incomes WHERE id = ? AND owner_id = ?').get(req.params.id, req.user.id);
    if (!inc)
      return res.status(404).json({
        error: 'No encontrado o sin permisos',
      });
    db.prepare('DELETE FROM incomes WHERE id = ?').run(inc.id);
    res.json({
      ok: true,
    });
  } catch (e) {
    next(e);
  }
});
export default router;
