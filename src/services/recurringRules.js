import db from '../db/connection.js';
import {
  isMember,
  montoArsDeRegla,
  personalSegment,
  fundSegment,
  segmentFilterSql,
  virtualesDelSegmento,
} from './segmentScope.js';
import { deriveVisibility, canEditTransaction } from './budgetPlanService.js';
import { SETTLEMENT_PAGADO, SETTLEMENT_DESCARTADO, SETTLEMENT_VIGENTES, esReservado } from './contableFilter.js';
import { pagarReservado, PagoError } from './reservadoPago.js';
import { normalizeText, tokenContainment } from './deduplication.js';
import { RECON_AMOUNT_TOLERANCE_PCT, RECON_AMOUNT_TOLERANCE_FLOOR_ARS } from './reconciliation/match.js';
const VIGENTES_SQL = SETTLEMENT_VIGENTES.map((x) => `'${x}'`).join(',');
export const MESES_POR_DEFECTO = 36;
const RE_PERIODO = /^\d{4}-(0[1-9]|1[0-2])$/;
export const esPeriodo = (p) => typeof p === 'string' && RE_PERIODO.test(p);
export function sumarMeses(periodo, n) {
  const [y, m] = periodo.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}
export function mesActual(now = new Date()) {
  return now.toISOString().slice(0, 7);
}
export class RecurrenteError extends Error {
  constructor(code, status, message) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
const err = (code, status, message) => new RecurrenteError(code, status, message);
export function getRule(id) {
  return db.prepare('SELECT * FROM recurring_rules WHERE id = ?').get(id) || null;
}
export function assertPuedeGestionar(uid, rule) {
  const ok = rule && (rule.budget_plan_id == null ? rule.owner_id === uid : isMember(uid, rule.budget_plan_id));
  if (!ok) throw err('recurrente_no_encontrado', 404, 'No encontramos ese gasto recurrente.');
  return rule;
}
export function listarReglas(uid, planId) {
  if (planId != null && !isMember(uid, planId)) throw err('fund_not_found', 404, 'Fondo no encontrado');
  const where = planId == null ? 'r.budget_plan_id IS NULL AND r.owner_id = ?' : 'r.budget_plan_id = ?';
  return db
    .prepare(
      `
    SELECT r.*, c.name AS category_name, c.icon AS category_icon, c.color AS category_color
    FROM recurring_rules r LEFT JOIN categories c ON c.id = r.category_id
    WHERE ${where}
    ORDER BY CASE r.status WHEN 'activa' THEN 0 WHEN 'pausada' THEN 1 ELSE 2 END, r.description COLLATE NOCASE, r.id
  `,
    )
    .all(planId == null ? uid : planId);
}
function normalizarNueva(uid, body, fromMin) {
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  if (!description) throw err('descripcion_requerida', 400, 'Falta la descripción.');
  const amount = Number(body.amount);
  if (!(Number.isFinite(amount) && amount > 0))
    throw err('monto_invalido', 400, 'El monto tiene que ser un número mayor que cero.');
  const currency = body.currency === 'USD' ? 'USD' : 'ARS';
  const planId = body.budget_plan_id == null || body.budget_plan_id === '' ? null : Number(body.budget_plan_id);
  if (planId != null && !(Number.isSafeInteger(planId) && planId > 0 && isMember(uid, planId))) {
    throw err('fund_not_found', 404, 'Fondo no encontrado');
  }
  if (planId != null && db.prepare('SELECT type FROM budget_plans WHERE id = ?').get(planId)?.type === 'proyecto') {
    throw err(
      'proyecto_sin_recurrentes',
      400,
      'Un fondo de proyecto no tiene gastos recurrentes. Elige un fondo mensual o tu Personal.',
    );
  }
  const from = body.from_period ?? fromMin;
  if (!esPeriodo(from)) throw err('periodo_invalido', 400, 'El mes tiene que ser AAAA-MM.');
  if (from < fromMin)
    throw err('desde_en_el_pasado', 400, 'Un gasto recurrente empieza este mes o después: no se cargan meses pasados.');
  const until = body.until_period ?? sumarMeses(from, MESES_POR_DEFECTO - 1);
  if (!esPeriodo(until)) throw err('periodo_invalido', 400, 'El mes tiene que ser AAAA-MM.');
  if (until < from) throw err('hasta_antes_de_desde', 400, '"Hasta" no puede ser anterior a "desde".');
  const category_id = body.category_id == null || body.category_id === '' ? null : Number(body.category_id);
  return {
    description,
    amount,
    currency,
    category_id,
    budget_plan_id: planId,
    from_period: from,
    until_period: until,
  };
}
function insertarRegla(uid, r, extra = {}) {
  let id;
  try {
    id = db
      .prepare(
        `
      INSERT INTO recurring_rules (owner_id, budget_plan_id, description, amount, currency, category_id,
        from_period, until_period, status, replaces_rule_id, source_transaction_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'activa', ?, ?)
    `,
      )
      .run(
        uid,
        r.budget_plan_id,
        r.description,
        r.amount,
        r.currency,
        r.category_id,
        r.from_period,
        r.until_period,
        extra.replaces_rule_id ?? null,
        extra.source_transaction_id ?? null,
      ).lastInsertRowid;
  } catch (e) {
    if (e?.code === 'SQLITE_CONSTRAINT_UNIQUE' && /source_transaction_id/.test(e.message)) {
      throw err('ya_recurrente', 409, 'Este gasto ya es recurrente. Para cambiarlo, usa Gestionar.');
    }
    throw e;
  }
  return getRule(id);
}
export function noSumaComoGasto(tx) {
  return (
    tx.settlement_status === SETTLEMENT_DESCARTADO ||
    tx.approval_status === 'rechazada' ||
    Number(tx.is_duplicate) === 1
  );
}
export function reglaVivaDeOrigen(txId) {
  return (
    db
      .prepare(
        `SELECT * FROM recurring_rules WHERE source_transaction_id = ? AND status IN ('activa','pausada')
    ORDER BY id DESC LIMIT 1`,
      )
      .get(txId) || null
  );
}
export function crearRegla(uid, body, now = new Date()) {
  const hoy = mesActual(now);
  const r = normalizarNueva(
    uid,
    {
      ...body,
      from_period: body.from_period ?? sumarMeses(hoy, 1),
    },
    hoy,
  );
  return insertarRegla(uid, r);
}
export function crearReglaDesdeGasto(uid, tx, now = new Date(), { exigirQueSume = false } = {}) {
  if (tx.settlement_status === SETTLEMENT_DESCARTADO || (exigirQueSume && noSumaComoGasto(tx))) {
    throw err(
      'gasto_descartado',
      409,
      'Este gasto no cuenta (descartado, rechazado o duplicado): no puede ser recurrente.',
    );
  }
  if (tx.recurring_rule_id != null) {
    throw err('instancia_de_recurrente', 409, 'Este gasto ya es un mes de un gasto recurrente.');
  }
  if (reglaVivaDeOrigen(tx.id))
    throw err('ya_recurrente', 409, 'Este gasto ya es recurrente. Para cambiarlo, usa Gestionar.');
  const periodoGasto = tx.period || tx.date.slice(0, 7);
  const desde = [sumarMeses(periodoGasto, 1), sumarMeses(mesActual(now), 1)].sort().pop();
  const r = normalizarNueva(
    uid,
    {
      description: tx.description,
      amount: tx.origin_currency === 'USD' ? tx.amount_usd : tx.amount_ars,
      currency: tx.origin_currency === 'USD' ? 'USD' : 'ARS',
      category_id: tx.category_id,
      budget_plan_id: tx.budget_plan_id,
      from_period: desde,
    },
    desde,
  );
  return insertarRegla(uid, r, {
    source_transaction_id: tx.id,
  });
}
export function editarRegla(uid, id, body, now = new Date()) {
  const rule = assertPuedeGestionar(uid, getRule(id));
  const sets = [],
    vals = [];
  if (body.until_period !== undefined) {
    if (!esPeriodo(body.until_period)) throw err('periodo_invalido', 400, 'El mes tiene que ser AAAA-MM.');
    if (body.until_period < rule.from_period)
      throw err('hasta_antes_de_desde', 400, '"Hasta" no puede ser anterior a "desde".');
    if (body.until_period < mesActual(now))
      throw err('hasta_en_el_pasado', 400, '"Hasta" no puede quedar en un mes que ya pasó.');
    if (rule.status !== 'activa')
      throw err('recurrente_no_activo', 409, 'Este gasto recurrente está pausado o terminado.');
    sets.push('until_period = ?');
    vals.push(body.until_period);
  }
  if (body.description !== undefined) {
    const d = typeof body.description === 'string' ? body.description.trim() : '';
    if (!d) throw err('descripcion_requerida', 400, 'Falta la descripción.');
    sets.push('description = ?');
    vals.push(d);
  }
  if (!sets.length) throw err('nada_que_actualizar', 400, 'Nada que actualizar.');
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  db.prepare(`UPDATE recurring_rules SET ${sets.join(', ')} WHERE id = ?`).run(...vals, rule.id);
  return getRule(rule.id);
}
function reservadosDesde(ruleId, desde) {
  return db
    .prepare(
      `SELECT COUNT(*) c FROM transactions
    WHERE recurring_rule_id = ? AND recurring_period >= ? AND payment_method_id IS NULL
      AND settlement_status <> '${SETTLEMENT_DESCARTADO}'`,
    )
    .get(ruleId, desde).c;
}
function validarDesde(body, now) {
  const hoy = mesActual(now);
  const desde = body.desde_period ?? hoy;
  if (!esPeriodo(desde)) throw err('periodo_invalido', 400, 'El mes tiene que ser AAAA-MM.');
  if (desde < hoy) throw err('desde_en_el_pasado', 400, 'No se puede pausar ni terminar un mes que ya pasó.');
  return desde;
}
export function cortarRegla(uid, id, body, estado, now = new Date()) {
  const rule = assertPuedeGestionar(uid, getRule(id));
  if (rule.status === 'cerrada') throw err('recurrente_no_activo', 409, 'Este gasto recurrente ya terminó.');
  if (estado === 'pausada' && rule.status !== 'activa')
    throw err('recurrente_no_activo', 409, 'Este gasto recurrente ya está pausado.');
  const desde = validarDesde(body, now);
  const until = [rule.until_period, sumarMeses(desde, -1)].sort()[0];
  db.prepare(
    `UPDATE recurring_rules SET status = ?, until_period = ?,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
  ).run(estado, until, rule.id);
  return {
    rule: getRule(rule.id),
    reservados_materializados: reservadosDesde(rule.id, desde),
  };
}
export function reanudarRegla(uid, id, body, now = new Date()) {
  const rule = assertPuedeGestionar(uid, getRule(id));
  if (rule.status !== 'pausada') throw err('recurrente_no_pausado', 409, 'Este gasto recurrente no está pausado.');
  const desde = validarDesde(body, now);
  return db.transaction(() => {
    db.prepare(
      `UPDATE recurring_rules SET status = 'cerrada', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
    ).run(rule.id);
    return insertarRegla(
      rule.owner_id,
      {
        description: rule.description,
        amount: rule.amount,
        currency: rule.currency,
        category_id: rule.category_id,
        budget_plan_id: rule.budget_plan_id,
        from_period: desde,
        until_period: sumarMeses(desde, MESES_POR_DEFECTO - 1),
      },
      {
        replaces_rule_id: rule.id,
        source_transaction_id: rule.source_transaction_id,
      },
    );
  })();
}
export function partirRegla(uid, id, body) {
  const rule = assertPuedeGestionar(uid, getRule(id));
  if (rule.status !== 'activa')
    throw err('recurrente_no_activo', 409, 'Este gasto recurrente está pausado o terminado.');
  const period = body.period;
  if (!esPeriodo(period)) throw err('periodo_invalido', 400, 'El mes tiene que ser AAAA-MM.');
  if (period < rule.from_period || period > rule.until_period)
    throw err('mes_fuera_del_recurrente', 404, 'Ese mes no es de este gasto recurrente.');
  const amount = body.amount !== undefined ? Number(body.amount) : rule.amount;
  if (!(Number.isFinite(amount) && amount > 0))
    throw err('monto_invalido', 400, 'El monto tiene que ser un número mayor que cero.');
  const category_id =
    body.category_id !== undefined
      ? body.category_id === '' || body.category_id == null
        ? null
        : Number(body.category_id)
      : rule.category_id;
  return db.transaction(() => {
    db.prepare(
      `UPDATE recurring_rules SET status = 'cerrada', until_period = ?,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
    ).run(sumarMeses(period, -1), rule.id);
    const nueva = insertarRegla(
      rule.owner_id,
      {
        description: rule.description,
        amount,
        currency: rule.currency,
        category_id,
        budget_plan_id: rule.budget_plan_id,
        from_period: period,
        until_period: rule.until_period,
      },
      {
        replaces_rule_id: rule.id,
        source_transaction_id: rule.source_transaction_id,
      },
    );
    db.prepare(
      'UPDATE transactions SET recurring_rule_id = ? WHERE recurring_rule_id = ? AND recurring_period >= ?',
    ).run(nueva.id, rule.id, period);
    const fila = filaDeInstancia(nueva.id, period);
    if (fila && esReservado(fila)) {
      db.prepare(
        `UPDATE transactions SET amount_ars = ?, amount_usd = ?, category_id = ?,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
      ).run(montoArsDeRegla(nueva, period), nueva.currency === 'USD' ? nueva.amount : null, category_id, fila.id);
    }
    return nueva;
  })();
}
export function filaDeInstancia(ruleId, period) {
  return (
    db.prepare('SELECT * FROM transactions WHERE recurring_rule_id = ? AND recurring_period = ?').get(ruleId, period) ||
    null
  );
}
function materializar(rule, period, estado) {
  const montoArs = montoArsDeRegla(rule, period);
  if (montoArs == null)
    throw err('no_rate_for_usd', 422, 'No hay ninguna cotización del dólar cargada para valorizar este mes.');
  db.prepare(
    `
    INSERT INTO transactions (owner_id, visibility, date, description, amount_ars, amount_usd, category_id,
      source, budget_plan_id, period, origin_currency, settlement_status, approval_status,
      recurring_rule_id, recurring_period)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'recurrente', ?, ?, ?, ?, 'aprobada', ?, ?)
    ON CONFLICT (recurring_rule_id, recurring_period) WHERE recurring_rule_id IS NOT NULL DO NOTHING
  `,
  ).run(
    rule.owner_id,
    deriveVisibility(rule.budget_plan_id),
    `${period}-01`,
    rule.description,
    montoArs,
    rule.currency === 'USD' ? rule.amount : null,
    rule.category_id,
    rule.budget_plan_id,
    period,
    rule.currency,
    estado === SETTLEMENT_DESCARTADO ? SETTLEMENT_DESCARTADO : SETTLEMENT_PAGADO,
    rule.id,
    period,
  );
  return filaDeInstancia(rule.id, period);
}
function reglaYMes(uid, id, period) {
  const rule = assertPuedeGestionar(uid, getRule(id));
  if (!esPeriodo(period)) throw err('periodo_invalido', 400, 'El mes tiene que ser AAAA-MM.');
  if (period < rule.from_period || period > rule.until_period)
    throw err('mes_fuera_del_recurrente', 404, 'Ese mes no es de este gasto recurrente.');
  return rule;
}
function assertFilaDeLaRegla(uid, rule, fila) {
  if (fila && (!canEditTransaction(fila, uid) || (fila.budget_plan_id ?? null) !== (rule.budget_plan_id ?? null))) {
    throw err('recurrente_no_encontrado', 404, 'No encontramos ese gasto recurrente.');
  }
  return fila;
}
export function editarMes(uid, id, period, body = {}) {
  const rule = reglaYMes(uid, id, period);
  return db.transaction(() => {
    const fila = assertFilaDeLaRegla(uid, rule, materializar(rule, period, 'reservado'));
    if (!esReservado(fila)) {
      throw err(
        'instancia_no_reservada',
        409,
        fila.settlement_status === SETTLEMENT_DESCARTADO
          ? 'Ese mes está descartado.'
          : 'Ese mes ya está pagado: edítalo como un gasto.',
      );
    }
    const sets = [],
      vals = [];
    if (body.amount !== undefined) {
      const a = Number(body.amount);
      if (!(Number.isFinite(a) && a > 0))
        throw err('monto_invalido', 400, 'El monto tiene que ser un número mayor que cero.');
      sets.push('amount_ars = ?', 'amount_usd = ?');
      vals.push(
        montoArsDeRegla(
          {
            ...rule,
            amount: a,
          },
          period,
        ),
        rule.currency === 'USD' ? a : null,
      );
    }
    if (body.category_id !== undefined) {
      sets.push('category_id = ?');
      vals.push(body.category_id === '' ? null : body.category_id);
    }
    if (body.description !== undefined) {
      const d = typeof body.description === 'string' ? body.description.trim() : '';
      if (!d) throw err('descripcion_requerida', 400, 'Falta la descripción.');
      sets.push('description = ?');
      vals.push(d);
    }
    if (body.period !== undefined) {
      if (!esPeriodo(body.period)) throw err('periodo_invalido', 400, 'El mes tiene que ser AAAA-MM.');
      sets.push('period = ?');
      vals.push(body.period);
    }
    if (sets.length) {
      sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
      db.prepare(`UPDATE transactions SET ${sets.join(', ')} WHERE id = ?`).run(...vals, fila.id);
    }
    return filaDeInstancia(rule.id, period);
  })();
}
export function descartarMes(uid, id, period) {
  const rule = reglaYMes(uid, id, period);
  return db.transaction(() => {
    const fila = assertFilaDeLaRegla(uid, rule, materializar(rule, period, SETTLEMENT_DESCARTADO));
    if (fila.settlement_status !== SETTLEMENT_DESCARTADO && fila.payment_method_id != null) {
      throw err('instancia_pagada', 409, 'Ese mes ya está pagado: si no va, borra el gasto.');
    }
    if (esReservado(fila)) db.prepare(DESCARTAR_INSTANCIA_SQL).run(fila.id);
    return filaDeInstancia(rule.id, period);
  })();
}
export function restaurarMes(uid, id, period) {
  const rule = reglaYMes(uid, id, period);
  return db.transaction(() => {
    const fila = assertFilaDeLaRegla(uid, rule, filaDeInstancia(rule.id, period));
    if (!fila) return null;
    if (fila.settlement_status !== SETTLEMENT_DESCARTADO && fila.payment_method_id != null) {
      throw err('instancia_pagada', 409, 'Ese mes ya está pagado.');
    }
    if (fila.settlement_status === SETTLEMENT_DESCARTADO) {
      db.prepare(
        `UPDATE transactions SET settlement_status = '${SETTLEMENT_PAGADO}',
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND payment_method_id IS NULL`,
      ).run(fila.id);
    }
    return filaDeInstancia(rule.id, period);
  })();
}
export const DESCARTAR_INSTANCIA_SQL = `UPDATE transactions
   SET is_duplicate = 0, duplicate_of = NULL, settlement_status = '${SETTLEMENT_DESCARTADO}',
       payment_method_id = NULL, dedup_hash = NULL, batch_id = NULL, hold_reason = NULL,
       approval_status = 'aprobada', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE id = ?`;
export function senalesRecurrentes(rows) {
  const out = new Map();
  const ids = rows.map((r) => r.id).filter((id) => id != null);
  if (!ids.length) return out;
  const forma = (r, kind) => ({
    rule_id: r.id,
    until_period: r.until_period,
    status: r.status,
    kind,
  });
  const ruleIds = [...new Set(rows.map((r) => r.recurring_rule_id).filter((x) => x != null))];
  if (ruleIds.length) {
    const reglas = new Map(
      db
        .prepare(
          `SELECT id, until_period, status FROM recurring_rules
      WHERE id IN (${ruleIds.map(() => '?').join(',')})`,
        )
        .all(...ruleIds)
        .map((r) => [r.id, r]),
    );
    for (const row of rows) {
      const r = row.recurring_rule_id != null ? reglas.get(row.recurring_rule_id) : null;
      if (r) out.set(row.id, forma(r, 'instancia'));
    }
  }
  const origenes = db
    .prepare(
      `SELECT id, until_period, status, source_transaction_id FROM recurring_rules
    WHERE source_transaction_id IN (${ids.map(() => '?').join(',')}) AND status IN ('activa','pausada')
    ORDER BY id`,
    )
    .all(...ids);
  for (const r of origenes) if (!out.has(r.source_transaction_id)) out.set(r.source_transaction_id, forma(r, 'origen'));
  return out;
}
export function recurrenteDisponible(tx) {
  if (
    tx.budget_plan_id != null &&
    db.prepare('SELECT type FROM budget_plans WHERE id = ?').get(tx.budget_plan_id)?.type === 'proyecto'
  ) {
    return {
      ok: false,
      motivo: 'proyecto',
    };
  }
  if (reglaVivaDeOrigen(tx.id))
    return {
      ok: false,
      motivo: 'ya_recurrente',
    };
  if (tx.recurring_rule_id != null)
    return {
      ok: false,
      motivo: 'instancia',
    };
  if (noSumaComoGasto(tx))
    return {
      ok: false,
      motivo: 'descartado',
    };
  return {
    ok: true,
  };
}
export const CANDIDATOS_MAX = 3;
export const CANDIDATOS_DESC_MAX = 120;
export const CANDIDATOS_FLOOR_USD = 1;
const CANDIDATOS_DESC_MIN = 0.8;
export function candidatosDelMes(uid, { planId, period, amount, currency, categoryId = null, description = '' } = {}) {
  if (!esPeriodo(period)) return [];
  const monto = Number(amount);
  if (!(Number.isFinite(monto) && monto > 0)) return [];
  if (planId != null) {
    if (!(Number.isSafeInteger(planId) && planId > 0 && isMember(uid, planId))) return [];
    if (db.prepare('SELECT type FROM budget_plans WHERE id = ?').get(planId)?.type === 'proyecto') return [];
  }
  const mon = currency === 'USD' ? 'USD' : 'ARS';
  const cat = categoryId == null || categoryId === '' ? null : Number(categoryId);
  const desc = normalizeText(String(description ?? '').slice(0, CANDIDATOS_DESC_MAX));
  const segment = planId == null ? personalSegment(uid) : fundSegment(planId);
  const instancias = virtualesDelSegmento(segment, period).map((v) => ({
    rule_id: v.rule_id,
    period,
    virtual: true,
    transaction_id: null,
    description: v.description,
    amount: v.origin_currency === 'USD' ? v.amount_usd : v.amount_ars,
    currency: v.origin_currency,
    amount_ars: v.amount_ars,
    category_id: v.category_id,
  }));
  const sf = segmentFilterSql(segment, 'r');
  const sfT = segmentFilterSql(segment, 't');
  const materializadas = db
    .prepare(
      `
    SELECT t.id, t.recurring_rule_id, t.description, t.amount_ars, t.amount_usd, t.origin_currency, t.category_id
    FROM transactions t JOIN recurring_rules r ON r.id = t.recurring_rule_id
    WHERE t.recurring_period = ? AND t.payment_method_id IS NULL AND t.settlement_status IN (${VIGENTES_SQL})
      AND ${sf.clause} AND ${sfT.clause}
  `,
    )
    .all(period, ...sf.params, ...sfT.params);
  for (const t of materializadas) {
    const usd = t.origin_currency === 'USD';
    instancias.push({
      rule_id: t.recurring_rule_id,
      period,
      virtual: false,
      transaction_id: t.id,
      description: t.description,
      amount: usd ? t.amount_usd : t.amount_ars,
      currency: usd ? 'USD' : 'ARS',
      amount_ars: t.amount_ars,
      category_id: t.category_id,
    });
  }
  const catInfo = db.prepare('SELECT name, icon FROM categories WHERE id = ?');
  const out = [];
  for (const i of instancias) {
    const match = [];
    if (cat != null && i.category_id != null && Number(i.category_id) === cat) match.push('categoria');
    let diff = Infinity;
    if (i.currency === mon && Number.isFinite(i.amount)) {
      diff = Math.abs(monto - i.amount);
      const piso = mon === 'USD' ? CANDIDATOS_FLOOR_USD : RECON_AMOUNT_TOLERANCE_FLOOR_ARS;
      if (diff <= Math.max(Math.abs(i.amount) * RECON_AMOUNT_TOLERANCE_PCT, piso)) match.push('monto');
    }
    if (desc.length >= 3) {
      const otra = normalizeText(i.description);
      if (otra === desc || tokenContainment(desc, otra) >= CANDIDATOS_DESC_MIN) match.push('descripcion');
    }
    if (!match.length) continue;
    const c = i.category_id != null ? catInfo.get(i.category_id) : null;
    out.push({
      ...i,
      category_name: c ? c.name : null,
      category_icon: c ? c.icon : null,
      match,
      _diff: diff,
    });
  }
  return out
    .sort((a, b) => b.match.length - a.match.length || a._diff - b._diff || a.rule_id - b.rule_id)
    .slice(0, CANDIDATOS_MAX)
    .map(({ _diff, ...c }) => c);
}
export function pagarMes(uid, ruleId, period, body = {}, rate = null, now = new Date()) {
  const rule = reglaYMes(uid, ruleId, period);
  const { period: _ignorado, ...pago } = body || {};
  return db.transaction(() => {
    const fila = assertFilaDeLaRegla(uid, rule, materializar(rule, period, 'reservado'));
    if (!esReservado(fila)) {
      throw err('instancia_no_reservada', 409, 'Ese mes ya se pagó o se descartó.');
    }
    try {
      return pagarReservado(fila, uid, pago, rate, {
        now,
      });
    } catch (e) {
      if (e instanceof PagoError && e.code === 'no_es_reservado')
        throw err('instancia_no_reservada', 409, 'Ese mes ya se pagó o se descartó.');
      throw e;
    }
  })();
}
export function assertReglaYMes(uid, ruleId, period) {
  return reglaYMes(uid, ruleId, period);
}
