import { Router } from 'express';
import db from '../db/connection.js';
import { requireAuth } from '../middleware/auth.js';
import { getTodayRate, getAllRates } from '../services/dolarService.js';
const router = Router();
router.use(requireAuth);
router.get('/today', async (req, res, next) => {
  try {
    const rate = await getTodayRate();
    if (!rate)
      return res.status(503).json({
        error: 'Todavía no hay cotización del dólar',
        code: 'sin_cotizacion',
      });
    res.json(rate);
  } catch (e) {
    next(e);
  }
});
router.post('/refresh', (req, res) =>
  res.status(410).json({
    error: 'retirado',
    code: 'retirado',
  }),
);
router.get('/all', async (req, res, next) => {
  try {
    const rates = await getAllRates();
    res.json(rates);
  } catch (e) {
    next(e);
  }
});
router.get('/history', (req, res) => {
  const { from, to } = req.query;
  let sql = 'SELECT * FROM dollar_rates';
  const params = [];
  if (from && to) {
    sql += ' WHERE date BETWEEN ? AND ?';
    params.push(from, to);
  } else if (from) {
    sql += ' WHERE date >= ?';
    params.push(from);
  }
  sql += ' ORDER BY date DESC LIMIT 365';
  res.json(db.prepare(sql).all(...params));
});
export default router;
