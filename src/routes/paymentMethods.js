import { Router } from 'express';
import db from '../db/connection.js';
import { requireAuth } from '../middleware/auth.js';
import {
  composeLabel,
  normalizeIssuerText,
  normalizeIssuerNorm,
  PM_TYPES,
  PM_NETWORKS,
  TYPES_WITH_NETWORK,
  isValidIssuerText,
  INVALID_ISSUER,
} from '../services/paymentMethodLabel.js';
import { resolveFundId, isMember, memberUserIds } from '../services/budgetPlanService.js';
import { PM_UNIQUE_KEY_MATCH_SQL, PM_UNIQUE_KEY_EXPRS } from '../db/migrations.js';
const router = Router();
router.use(requireAuth);
function validateTypeNetwork(type, network) {
  if (type !== undefined && !PM_TYPES.includes(type)) {
    return {
      error: 'type inválido',
    };
  }
  let net = network ?? null;
  if (type !== undefined && !TYPES_WITH_NETWORK.includes(type)) {
    net = null;
  } else if (net != null && !PM_NETWORKS.includes(net)) {
    return {
      error: 'network inválido',
    };
  }
  return {
    network: net,
  };
}
const LAST4_RETIRED = Object.freeze({
  error: 'El campo «Últimos 4 o alias» ya no existe. Recarga la página y vuelve a intentarlo.',
  code: 'last4_retired',
});
function last4Vacio(raw) {
  return raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '');
}
function issuerTipoInvalido(raw) {
  return raw !== undefined && raw !== null && typeof raw !== 'string';
}
const ISSUER_ID_INVALIDO = Object.freeze({
  error: 'issuer_id inválido',
});
function parseIssuerId(raw) {
  let n = null;
  if (typeof raw === 'number') n = raw;
  else if (typeof raw === 'string' && /^\d+$/.test(raw)) n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
const PM_DUPLICATE = Object.freeze({
  error: 'Ya tienes un método activo igual (mismo tipo, banco y red). Elige otro banco o red, o usa el que ya tienes.',
  code: 'payment_method_duplicate',
});
function isPmDuplicateError(e) {
  return e?.code === 'SQLITE_CONSTRAINT_UNIQUE' && /idx_pm_unico_activo/.test(String(e.message));
}
function withLabel(row, loggedUserId) {
  if (!row) return row;
  const { last4: _retirado, ...sinLast4 } = row;
  let label = composeLabel(sinLast4);
  if (loggedUserId != null && row.user_id !== loggedUserId && row.owner_name) {
    label += ' · ' + row.owner_name;
  }
  return {
    ...sinLast4,
    label,
  };
}
router.get('/', (req, res) => {
  const uid = req.user.id;
  const fund = resolveFundId(req.query);
  let sql, params;
  if (fund.mode === 'fund' && isMember(uid, fund.id)) {
    const ids = memberUserIds(fund.id);
    const ph = ids.map(() => '?').join(',') || '0';
    sql = `
      SELECT pm.*, u.display_name AS owner_name, pi.display_name AS issuer_display
      FROM payment_methods pm
      JOIN users u ON u.id = pm.user_id
      LEFT JOIN payment_issuers pi ON pi.id = pm.issuer_id
      WHERE pm.user_id IN (${ph}) AND pm.is_active = 1
      ORDER BY pm.is_default DESC, pm.type, pm.issuer`;
    params = ids;
  } else {
    sql = `
      SELECT pm.*, u.display_name AS owner_name, pi.display_name AS issuer_display
      FROM payment_methods pm
      JOIN users u ON u.id = pm.user_id
      LEFT JOIN payment_issuers pi ON pi.id = pm.issuer_id
      WHERE pm.user_id = ? AND pm.is_active = 1
      ORDER BY pm.is_default DESC, pm.type, pm.issuer`;
    params = [uid];
  }
  const rows = db.prepare(sql).all(...params);
  res.json(rows.map((r) => withLabel(r, uid)));
});
router.post('/', (req, res) => {
  const { type, network, issuer, issuer_id, is_default, owner_user_id, budget_plan_id } = req.body;
  if (!last4Vacio(req.body.last4)) return res.status(400).json(LAST4_RETIRED);
  if (!type)
    return res.status(400).json({
      error: 'type es requerido',
    });
  if (issuerTipoInvalido(issuer)) return res.status(400).json(INVALID_ISSUER);
  const issuerIdPedido = issuer_id != null ? parseIssuerId(issuer_id) : null;
  if (issuer_id != null && issuerIdPedido == null) return res.status(400).json(ISSUER_ID_INVALIDO);
  const v = validateTypeNetwork(type, network);
  if (v.error)
    return res.status(400).json({
      error: v.error,
    });
  const esEfectivo = type === 'efectivo';
  if (!esEfectivo && issuer_id == null && !isValidIssuerText(issuer)) return res.status(400).json(INVALID_ISSUER);
  const ownerId = owner_user_id != null && Number(owner_user_id) !== req.user.id ? Number(owner_user_id) : req.user.id;
  if (ownerId !== req.user.id) {
    if (budget_plan_id == null) {
      return res.status(403).json({
        error: 'budget_plan_id es requerido para crear un método a nombre de otro usuario',
      });
    }
    if (!isMember(req.user.id, budget_plan_id) || !isMember(ownerId, budget_plan_id)) {
      return res.status(403).json({
        error: 'No autorizado: creador y dueño deben ser miembros del fondo',
      });
    }
  }
  let issuerText = esEfectivo ? null : issuer || null;
  let resolvedIssuerId = esEfectivo ? null : issuerIdPedido;
  let issuerNorm = null;
  if (resolvedIssuerId != null) {
    const cat = db
      .prepare('SELECT id, code, display_name FROM payment_issuers WHERE id = ? AND is_active = 1')
      .get(resolvedIssuerId);
    if (!cat) return res.status(400).json(ISSUER_ID_INVALIDO);
    issuerNorm = cat.code;
    issuerText = cat.display_name;
  } else if (issuerText) {
    const code = normalizeIssuerText(issuerText);
    const cat = code
      ? db.prepare('SELECT id, code, display_name FROM payment_issuers WHERE code = ? AND is_active = 1').get(code)
      : null;
    if (cat) {
      resolvedIssuerId = cat.id;
      issuerNorm = cat.code;
      issuerText = cat.display_name;
    } else {
      issuerNorm = normalizeIssuerNorm(issuerText);
    }
  }
  const existente = db
    .prepare(
      `
    SELECT * FROM payment_methods
    WHERE ${PM_UNIQUE_KEY_MATCH_SQL}
    ORDER BY is_active DESC, id LIMIT 1
  `,
    )
    .get(ownerId, type, v.network || '', resolvedIssuerId || 0, resolvedIssuerId == null ? issuerNorm : '');
  const ownerExtra = (row) => {
    if (row.user_id === req.user.id) return {};
    const u = db.prepare('SELECT display_name FROM users WHERE id = ?').get(row.user_id);
    return {
      owner_name: u?.display_name ?? null,
    };
  };
  const applyDefault = () => {
    if (is_default) db.prepare('UPDATE payment_methods SET is_default = 0 WHERE user_id = ?').run(ownerId);
  };
  if (existente) {
    const outcome = existente.is_active === 1 ? 'existing' : 'reactivated';
    db.transaction(() => {
      applyDefault();
      db.prepare(`UPDATE payment_methods SET is_active = 1, is_default = COALESCE(?, is_default) WHERE id = ?`).run(
        is_default != null ? (is_default ? 1 : 0) : null,
        existente.id,
      );
    })();
    const row = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(existente.id);
    return res.status(200).json({
      ...withLabel(row, req.user.id),
      outcome,
      ...ownerExtra(row),
    });
  }
  let newId;
  db.transaction(() => {
    applyDefault();
    newId = db
      .prepare(
        `
      INSERT INTO payment_methods
        (user_id, type, network, issuer, issuer_id, issuer_norm, is_default, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `,
      )
      .run(
        ownerId,
        type,
        v.network,
        issuerText,
        resolvedIssuerId,
        issuerNorm,
        is_default ? 1 : 0,
        req.user.id,
      ).lastInsertRowid;
  })();
  const created = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(newId);
  res.status(201).json({
    ...withLabel(created, req.user.id),
    outcome: 'created',
    ...ownerExtra(created),
  });
});
router.patch('/:id', (req, res) => {
  const pm = db.prepare('SELECT * FROM payment_methods WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!pm)
    return res.status(404).json({
      error: 'No encontrado',
    });
  const { type, network, is_default, is_active } = req.body;
  const rawLast4 = req.body.last4;
  if (!last4Vacio(rawLast4)) {
    const igualAlGuardado = typeof rawLast4 === 'string' && rawLast4.trim() === (pm.last4 ?? '');
    if (!igualAlGuardado) return res.status(400).json(LAST4_RETIRED);
  }
  const effectiveType = type !== undefined ? type : pm.type;
  const v = validateTypeNetwork(effectiveType, network !== undefined ? network : pm.network);
  if (v.error)
    return res.status(400).json({
      error: v.error,
    });
  const body = req.body ?? {};
  const traeIssuerId = Object.hasOwn(body, 'issuer_id');
  const traeIssuer = Object.hasOwn(body, 'issuer');
  const issuerIdVacio = body.issuer_id === undefined || body.issuer_id === null || body.issuer_id === '';
  if (issuerTipoInvalido(body.issuer)) return res.status(400).json(INVALID_ISSUER);
  const issuerTexto = typeof body.issuer === 'string' ? body.issuer.trim() : '';
  let issuerCambio = false;
  let nuevoIssuer = null;
  let nuevoIssuerId = null;
  let nuevoIssuerNorm = null;
  const issuerIdPedido = traeIssuerId && !issuerIdVacio ? parseIssuerId(body.issuer_id) : null;
  if (traeIssuerId && !issuerIdVacio && issuerIdPedido == null) return res.status(400).json(ISSUER_ID_INVALIDO);
  if (effectiveType === 'efectivo') {
    issuerCambio = pm.issuer != null || pm.issuer_id != null || pm.issuer_norm != null;
  } else if (traeIssuerId && !issuerIdVacio) {
    const cat = db
      .prepare('SELECT id, code, display_name FROM payment_issuers WHERE id = ? AND is_active = 1')
      .get(issuerIdPedido);
    if (!cat) return res.status(400).json(ISSUER_ID_INVALIDO);
    if (cat.id !== pm.issuer_id) {
      issuerCambio = true;
      nuevoIssuer = cat.display_name;
      nuevoIssuerId = cat.id;
      nuevoIssuerNorm = cat.code;
    }
  } else if (traeIssuer && issuerTexto !== '') {
    const issuer = body.issuer;
    if (issuer !== (pm.issuer ?? '')) {
      if (!isValidIssuerText(issuer)) return res.status(400).json(INVALID_ISSUER);
      issuerCambio = true;
      const code = normalizeIssuerText(issuer);
      const cat = code
        ? db.prepare('SELECT id, code, display_name FROM payment_issuers WHERE code = ? AND is_active = 1').get(code)
        : null;
      if (cat) {
        nuevoIssuer = cat.display_name;
        nuevoIssuerId = cat.id;
        nuevoIssuerNorm = cat.code;
      } else {
        nuevoIssuer = issuer;
        nuevoIssuerNorm = normalizeIssuerNorm(issuer);
      }
    }
  } else if (traeIssuerId || traeIssuer) {
    if (pm.issuer_id != null || pm.issuer != null) issuerCambio = true;
  }
  const previo = db
    .prepare(
      `
    SELECT pm.*, pi.display_name AS issuer_display
    FROM payment_methods pm
    LEFT JOIN payment_issuers pi ON pi.id = pm.issuer_id
    WHERE pm.id = ?
  `,
    )
    .get(req.params.id);
  const labelPrevio = composeLabel(previo);
  const keyBefore = db
    .prepare(
      'SELECT ' +
        PM_UNIQUE_KEY_EXPRS.map((e, i) => e + ' AS k' + i).join(', ') +
        ', is_active FROM payment_methods WHERE id = ?',
    )
    .get(req.params.id);
  try {
    db.transaction(() => {
      if (is_default) {
        db.prepare('UPDATE payment_methods SET is_default = 0 WHERE user_id = ?').run(req.user.id);
      }
      db.prepare(
        `
        UPDATE payment_methods SET
          type        = COALESCE(?, type),
          network     = ?,
          issuer      = CASE WHEN ? = 1 THEN ? ELSE issuer END,
          issuer_id   = CASE WHEN ? = 1 THEN ? ELSE issuer_id END,
          issuer_norm = CASE WHEN ? = 1 THEN ? ELSE issuer_norm END,
          is_default  = COALESCE(?, is_default),
          is_active   = COALESCE(?, is_active)
        WHERE id = ? AND user_id = ?
      `,
      ).run(
        type ?? null,
        v.network,
        issuerCambio ? 1 : 0,
        nuevoIssuer,
        issuerCambio ? 1 : 0,
        nuevoIssuerId,
        issuerCambio ? 1 : 0,
        nuevoIssuerNorm,
        is_default != null ? (is_default ? 1 : 0) : null,
        is_active != null ? (is_active ? 1 : 0) : null,
        req.params.id,
        req.user.id,
      );
      const keySql =
        'SELECT ' +
        PM_UNIQUE_KEY_EXPRS.map((e, i) => e + ' AS k' + i).join(', ') +
        ', is_active FROM payment_methods WHERE id = ?';
      const after = db.prepare(keySql).get(req.params.id);
      const keyOf = (row) => PM_UNIQUE_KEY_EXPRS.map((_, i) => row['k' + i]);
      const keyAntes = keyOf(keyBefore);
      const keyDespues = keyOf(after);
      const cambioClave = keyAntes.some((k, i) => k !== keyDespues[i]);
      const reactivo = !keyBefore.is_active && after.is_active;
      if (after.is_active && (cambioClave || reactivo)) {
        const otro = db
          .prepare(
            'SELECT id FROM payment_methods WHERE ' +
              PM_UNIQUE_KEY_MATCH_SQL +
              ' AND id <> ? AND is_active = 1 LIMIT 1',
          )
          .get(...keyDespues, req.params.id);
        if (otro)
          throw Object.assign(new Error('pm duplicate (clave con NULL)'), {
            pmDuplicate: true,
          });
      }
      const updated = db
        .prepare(
          `
        SELECT pm.*, pi.display_name AS issuer_display
        FROM payment_methods pm
        LEFT JOIN payment_issuers pi ON pi.id = pm.issuer_id
        WHERE pm.id = ?
      `,
        )
        .get(req.params.id);
      const labelNuevo = composeLabel(updated);
      const byFk = db
        .prepare(
          `
        UPDATE transactions
        SET notes = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE owner_id = ? AND payment_method_id = ?
          AND notes IS NOT ?
          AND (notes IS NULL OR notes = ?)
      `,
        )
        .run(labelNuevo, req.user.id, pm.id, labelNuevo, labelPrevio);
      res._historyUpdated = byFk.changes;
    })();
  } catch (e) {
    if (isPmDuplicateError(e) || e?.pmDuplicate) return res.status(409).json(PM_DUPLICATE);
    throw e;
  }
  const result = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(req.params.id);
  res.json({
    ...withLabel(result),
    history_updated: res._historyUpdated ?? 0,
  });
});
router.delete('/:id', (req, res) => {
  const pm = db.prepare('SELECT * FROM payment_methods WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!pm)
    return res.status(404).json({
      error: 'No encontrado',
    });
  db.prepare('UPDATE payment_methods SET is_active = 0 WHERE id = ?').run(req.params.id);
  res.status(204).end();
});
export const issuersRouter = Router();
issuersRouter.use(requireAuth);
issuersRouter.get('/', (req, res) => {
  const rows = db
    .prepare(
      `
    SELECT id, code, display_name, sort_order
    FROM payment_issuers
    WHERE is_active = 1
    ORDER BY sort_order, display_name
  `,
    )
    .all();
  res.json(rows);
});
export default router;
