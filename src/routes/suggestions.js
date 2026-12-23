import { Router } from 'express';
import db from '../db/connection.js';
import { requireAuth, visibilityFilter } from '../middleware/auth.js';
import { scanSuggestions, clampMonths } from '../services/suggestionEngine.js';
import { applyReclassification, markDuplicateTx, deleteTx } from '../services/transactionApply.js';
import { canEditTransaction } from '../services/budgetPlanService.js';
import { isAiTimeoutError } from '../services/aiErrors.js';
const router = Router();
router.use(requireAuth);
const VALID_TYPES = new Set(['reclasificacion', 'duplicado']);
const VALID_STATES = new Set(['pendiente', 'aprobada', 'descartada', 'aplicada']);
const HEARTBEAT_MS = Number(process.env.SUGGEST_HEARTBEAT_MS) > 0 ? Number(process.env.SUGGEST_HEARTBEAT_MS) : 15000;
router.post('/scan', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  const sendEvent = (data) => {
    try {
      res.write('data: ' + JSON.stringify(data) + '\n\n');
    } catch (_) {}
  };
  sendEvent({
    type: 'heartbeat',
    ts: Date.now(),
  });
  const hb = setInterval(
    () =>
      sendEvent({
        type: 'heartbeat',
        ts: Date.now(),
      }),
    HEARTBEAT_MS,
  );
  res.on('close', () => clearInterval(hb));
  try {
    const body = req.body || {};
    const months = body.months == null ? undefined : clampMonths(body.months);
    const result = await scanSuggestions(
      req.user.id,
      months == null
        ? {}
        : {
            months,
          },
    );
    sendEvent({
      type: 'done',
      result,
    });
  } catch (e) {
    const isTimeout = isAiTimeoutError(e);
    const text = isTimeout
      ? 'El análisis tardó demasiado. Intentá de nuevo en un momento.'
      : 'No se pudo completar el análisis. Intentá de nuevo.';
    console.error('[suggestions/scan] Error:', e && e.message);
    sendEvent({
      type: 'error',
      text,
      code: isTimeout ? 'timeout' : 'scan_failed',
    });
  } finally {
    clearInterval(hb);
    res.end();
  }
});
router.get('/', (req, res, next) => {
  try {
    const uid = req.user.id;
    const estado = req.query.estado != null ? String(req.query.estado) : 'pendiente';
    if (!VALID_STATES.has(estado)) {
      return res.status(400).json({
        error: 'estado inválido (pendiente|aprobada|descartada|aplicada)',
      });
    }
    const type = req.query.type != null ? String(req.query.type) : null;
    if (type != null && !VALID_TYPES.has(type)) {
      return res.status(400).json({
        error: 'type inválido (reclasificacion|duplicado)',
      });
    }
    const limit = clampInt(req.query.limit, 50, 1, 500);
    const offset = clampInt(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    const where = ['owner_id = ?', 'status = ?'];
    const params = [uid, estado];
    if (type) {
      where.push('type = ?');
      params.push(type);
    }
    const whereSql = where.join(' AND ');
    const total = db.prepare(`SELECT COUNT(*) AS c FROM suggestions WHERE ${whereSql}`).get(...params).c;
    const rows = db
      .prepare(
        `
      SELECT id, owner_id, type, status, transaction_id, related_transaction_id,
             dedupe_key, payload, run_id, created_at, resolved_at
      FROM suggestions
      WHERE ${whereSql}
      ORDER BY created_at DESC, id DESC
      LIMIT ? OFFSET ?
    `,
      )
      .all(...params, limit, offset);
    const data = rows.map((r) => ({
      ...r,
      payload: safeParse(r.payload),
    }));
    res.json({
      data,
      total,
    });
  } catch (e) {
    next(e);
  }
});
router.get('/runs', (req, res, next) => {
  try {
    const uid = req.user.id;
    const limit = clampInt(req.query.limit, 10, 1, 100);
    const data = db
      .prepare(
        `
      SELECT * FROM suggestion_runs
      WHERE owner_id = ?
      ORDER BY started_at DESC, id DESC
      LIMIT ?
    `,
      )
      .all(uid, limit);
    res.json({
      data,
    });
  } catch (e) {
    next(e);
  }
});
const NOW_SQL = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
function loadOwnedSuggestion(id, ownerId) {
  return db.prepare('SELECT * FROM suggestions WHERE id = ? AND owner_id = ?').get(id, ownerId);
}
function loadVisibleTx(id, userId) {
  if (id == null) return null;
  return db.prepare(`SELECT * FROM transactions WHERE id = ? AND ${visibilityFilter(userId)}`).get(id);
}
router.post('/:id/approve', (req, res, next) => {
  try {
    const uid = req.user.id;
    const sug = loadOwnedSuggestion(req.params.id, uid);
    if (!sug)
      return res.status(404).json({
        error: 'No encontrada o sin permisos',
      });
    if (sug.type !== 'reclasificacion') {
      return res.status(400).json({
        error: 'tipo no aprobable por esta vía (usá /resolve-duplicate)',
      });
    }
    if (sug.status !== 'pendiente') {
      return res.status(409).json({
        error: 'La sugerencia ya no está pendiente',
      });
    }
    const tx = loadVisibleTx(sug.transaction_id, uid);
    if (!tx)
      return res.status(409).json({
        error: 'El gasto fue modificado o eliminado',
        code: 'tx_stale',
      });
    if (!canEditTransaction(tx, uid))
      return res.status(403).json({
        error: 'Sin permiso para modificar este gasto',
      });
    const payload = safeParse(sug.payload) || {};
    const categoryId = payload.category && payload.category.suggested_id != null ? payload.category.suggested_id : null;
    const reference = payload.reference && payload.reference.suggested != null ? payload.reference.suggested : null;
    const out = db.transaction(() => {
      const { applied } = applyReclassification(tx, tx.owner_id, {
        categoryId,
        reference,
      });
      db.prepare(`UPDATE suggestions SET status = 'aplicada', resolved_at = ${NOW_SQL} WHERE id = ?`).run(sug.id);
      return applied;
    })();
    const updated = db.prepare('SELECT id, status, resolved_at FROM suggestions WHERE id = ?').get(sug.id);
    res.json({
      ok: true,
      suggestion: updated,
      applied: out,
      transaction_id: tx.id,
    });
  } catch (e) {
    next(e);
  }
});
router.post('/:id/discard', (req, res, next) => {
  try {
    const uid = req.user.id;
    const sug = loadOwnedSuggestion(req.params.id, uid);
    if (!sug)
      return res.status(404).json({
        error: 'No encontrada o sin permisos',
      });
    if (sug.status !== 'pendiente') {
      return res.status(409).json({
        error: 'La sugerencia ya no está pendiente',
      });
    }
    db.prepare(`UPDATE suggestions SET status = 'descartada', resolved_at = ${NOW_SQL} WHERE id = ?`).run(sug.id);
    const updated = db.prepare('SELECT id, status, resolved_at FROM suggestions WHERE id = ?').get(sug.id);
    res.json({
      ok: true,
      suggestion: updated,
    });
  } catch (e) {
    next(e);
  }
});
router.post('/:id/resolve-duplicate', (req, res, next) => {
  try {
    const uid = req.user.id;
    const mode = (req.body || {}).mode;
    if (mode !== 'mark' && mode !== 'delete') {
      return res.status(400).json({
        error: 'mode inválido (mark|delete)',
      });
    }
    const sug = loadOwnedSuggestion(req.params.id, uid);
    if (!sug)
      return res.status(404).json({
        error: 'No encontrada o sin permisos',
      });
    if (sug.type !== 'duplicado') {
      return res.status(400).json({
        error: 'tipo no resoluble por esta vía',
      });
    }
    if (sug.status !== 'pendiente') {
      return res.status(409).json({
        error: 'La sugerencia ya no está pendiente',
      });
    }
    const base = loadVisibleTx(sug.transaction_id, uid);
    const related = loadVisibleTx(sug.related_transaction_id, uid);
    if (!base || !related) {
      return res.status(409).json({
        error: 'El gasto fue modificado o eliminado',
        code: 'tx_stale',
      });
    }
    if (!canEditTransaction(related, uid)) {
      return res.status(403).json({
        error: 'Sin permiso para modificar este gasto',
      });
    }
    const out = db.transaction(() => {
      db.prepare(`UPDATE suggestions SET status = 'aplicada', resolved_at = ${NOW_SQL} WHERE id = ?`).run(sug.id);
      const resolved = db.prepare('SELECT id, status, resolved_at FROM suggestions WHERE id = ?').get(sug.id);
      if (mode === 'mark') {
        markDuplicateTx(related.id, base.id, related.owner_id);
      } else {
        deleteTx(related.id, related.owner_id);
      }
      return resolved;
    })();
    const body = {
      ok: true,
      suggestion: out,
      mode,
    };
    if (mode === 'mark') body.marked_id = related.id;
    else body.deleted_id = related.id;
    res.json(body);
  } catch (e) {
    next(e);
  }
});
function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch (_) {
    return null;
  }
}
function clampInt(v, def, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(lo, Math.min(hi, Math.floor(n)));
}
export default router;
