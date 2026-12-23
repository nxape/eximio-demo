import { Router } from 'express';
import db from '../db/connection.js';
import { requireAuth, visibilityFilter } from '../middleware/auth.js';
import { canEditTransaction } from '../services/budgetPlanService.js';
import { APPROVAL_CONTABLE } from '../services/contableFilter.js';
const router = Router();
router.use(requireAuth);
const NOW_SQL = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
function loadVisibleTx(id, userId) {
  return db.prepare(`SELECT * FROM transactions WHERE id = ? AND ${visibilityFilter(userId)}`).get(id);
}
function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch (_) {
    return null;
  }
}
function authorizeHold(id, uid) {
  const tx = loadVisibleTx(id, uid);
  if (!tx)
    return {
      error: {
        status: 404,
        body: {
          error: 'No encontrada o sin permisos',
        },
      },
    };
  if (!canEditTransaction(tx, uid)) {
    return {
      error: {
        status: 403,
        body: {
          error: 'Sin permiso para modificar este gasto',
        },
      },
    };
  }
  if (tx.approval_status !== 'pendiente') {
    return {
      error: {
        status: 409,
        body: {
          error: 'La transacción ya no está pendiente',
          code: 'not_pending',
        },
      },
    };
  }
  return {
    tx,
  };
}
router.get('/', (req, res, next) => {
  try {
    const uid = req.user.id;
    const lote = db
      .prepare(
        `
      SELECT id, source, origin, rows_read, pendientes_iniciales, created_at
      FROM load_batches WHERE owner_id = ? ORDER BY id DESC LIMIT 1
    `,
      )
      .get(uid);
    let ultima_carga = null;
    if (lote) {
      const porEstado = db
        .prepare(
          `
        SELECT approval_status, COUNT(*) AS n, COALESCE(SUM(amount_ars),0) AS suma
        FROM transactions WHERE batch_id = ? GROUP BY approval_status
      `,
        )
        .all(lote.id);
      const of = (st) =>
        porEstado.find((r) => r.approval_status === st) || {
          n: 0,
          suma: 0,
        };
      const aprobadas = of('aprobada');
      const pendientes = of('pendiente');
      ultima_carga = {
        batch_id: lote.id,
        fecha: lote.created_at,
        origen: lote.origin,
        source: lote.source,
        rows_read: lote.rows_read,
        leidas: porEstado.reduce((a, r) => a + r.n, 0),
        aprobadas: aprobadas.n,
        pendientes: pendientes.n,
        pendientes_iniciales: lote.pendientes_iniciales,
        suma_aprobada_ars: aprobadas.suma,
        suma_pendiente_ars: pendientes.suma,
      };
    }
    const pendientes = db
      .prepare(
        `
      SELECT t.id, t.date, t.description, t.amount_ars, t.amount_usd, t.origin_currency, t.period,
             t.payment_method_id, t.category_id, t.owner_id, t.hold_reason, t.batch_id,
             t.duplicate_of, t.notes AS pm_label,
             c.name AS category_name, u.display_name AS owner_name,
             pm.type AS pm_type, pm.network AS pm_network, pm.issuer AS pm_issuer, pm.last4 AS pm_last4
      FROM transactions t
      LEFT JOIN categories c ON c.id = t.category_id
      LEFT JOIN users u ON u.id = t.owner_id
      LEFT JOIN payment_methods pm ON pm.id = t.payment_method_id
      WHERE t.approval_status = 'pendiente' AND ${visibilityFilter(uid, 't')}
      ORDER BY t.date DESC, t.id DESC
    `,
      )
      .all();
    const getDup = db.prepare(`
      SELECT id, description, date, amount_ars, amount_usd, origin_currency FROM transactions
      WHERE id = ? AND ${visibilityFilter(uid)}
    `);
    const pendientesOut = pendientes.map((p) => ({
      ...p,
      duplicate_of: p.duplicate_of ? getDup.get(p.duplicate_of) || null : null,
    }));
    const sugerencias = db
      .prepare(
        `
      SELECT id, owner_id, type, status, transaction_id, related_transaction_id,
             dedupe_key, payload, run_id, created_at, resolved_at
      FROM suggestions
      WHERE owner_id = ? AND status = 'pendiente'
      ORDER BY created_at DESC, id DESC
      LIMIT 50
    `,
      )
      .all(uid)
      .map((r) => ({
        ...r,
        payload: safeParse(r.payload),
      }));
    res.json({
      ultima_carga,
      pendientes: pendientesOut,
      sugerencias,
    });
  } catch (e) {
    next(e);
  }
});
router.post('/:id/approve', (req, res, next) => {
  try {
    const uid = req.user.id;
    const { error, tx } = authorizeHold(req.params.id, uid);
    if (error) return res.status(error.status).json(error.body);
    if (Number(tx.amount_ars) === 0 && Number(tx.amount_usd) > 0) {
      return res.status(409).json({
        error: 'Falta el monto en pesos: derivalo antes de aprobar',
        code: 'monto_sin_derivar',
        amount_usd: tx.amount_usd,
      });
    }
    db.prepare(
      `
      UPDATE transactions SET approval_status = ?, updated_at = ${NOW_SQL} WHERE id = ?
    `,
    ).run(APPROVAL_CONTABLE, tx.id);
    res.json({
      ok: true,
      transaction_id: tx.id,
    });
  } catch (e) {
    next(e);
  }
});
router.post('/:id/reject', (req, res, next) => {
  try {
    const uid = req.user.id;
    const { error, tx } = authorizeHold(req.params.id, uid);
    if (error) return res.status(error.status).json(error.body);
    db.prepare(
      `
      UPDATE transactions SET approval_status = 'rechazada', updated_at = ${NOW_SQL} WHERE id = ?
    `,
    ).run(tx.id);
    res.json({
      ok: true,
      transaction_id: tx.id,
    });
  } catch (e) {
    next(e);
  }
});
export default router;
