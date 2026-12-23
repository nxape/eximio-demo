import { Router } from 'express';
import db from '../db/connection.js';
import { requireAuth, visibilityFilter } from '../middleware/auth.js';
import { buildDedupHash } from '../services/deduplication.js';
import { getRateForDate, computeAmountUsd, computeAmountArs } from '../services/dolarService.js';
import { reviewTransaction } from '../services/claude.js';
import { deriveVisibility, canEditTransaction } from '../services/budgetPlanService.js';
import { resolveSegment, segmentFilterSql, virtualesDelSegmento, isMember } from '../services/segmentScope.js';
import {
  crearReglaDesdeGasto,
  RecurrenteError,
  senalesRecurrentes,
  recurrenteDisponible,
} from '../services/recurringRules.js';
import { pagarReservado, validarPago, fechaDePago, PagoError } from '../services/reservadoPago.js';
import { effectiveMonthSql } from '../services/dateUtils.js';
import { composeLabel } from '../services/paymentMethodLabel.js';
import { learnReference, findEqualUnreferenced, propagateReference } from '../services/referenceLearning.js';
import { deleteTx } from '../services/transactionApply.js';
import {
  contableSql,
  reservadoSql,
  esReservado,
  SETTLEMENT_PAGADO,
  SETTLEMENT_RESERVADO,
  SETTLEMENT_DESCARTADO,
} from '../services/contableFilter.js';
import {
  resolvePaymentMethod,
  paymentMethodAllowed,
  PM_NOT_ALLOWED,
  fundWriteAllowed,
  FUND_NOT_FOUND,
} from '../services/paymentMethodAccess.js';
import { crearGasto, GastoAltaError, normalizarMetodoDelBody, normalizeOriginCurrency } from '../services/gastoAlta.js';
function paymentMethodName(pmId, userId, planId) {
  const pm = resolvePaymentMethod(pmId, userId, planId);
  return pm ? composeLabel(pm) : null;
}
const pmRejected = (res) =>
  res.status(403).json({
    error: PM_NOT_ALLOWED.error,
    code: PM_NOT_ALLOWED.code,
  });
const fundRejected = (res) =>
  res.status(404).json({
    error: FUND_NOT_FOUND.error,
    code: FUND_NOT_FOUND.code,
  });
const RESERVADO_ERR = Object.freeze({
  settlement_invalido: {
    status: 400,
    code: 'settlement_status_invalido',
    error: "settlement_status sólo puede ser 'pagado' o 'reservado'.",
  },
  con_metodo: {
    status: 400,
    code: 'reservado_con_metodo',
    error: 'Un gasto reservado todavía no se pagó: va sin método de pago.',
  },
  descartado: {
    status: 409,
    code: 'gasto_descartado',
    error: 'Este gasto está descartado: no lleva método ni puede ser recurrente.',
  },
});
const reservadoErr = (res, k) =>
  res.status(RESERVADO_ERR[k].status).json({
    error: RESERVADO_ERR[k].error,
    code: RESERVADO_ERR[k].code,
  });
const pagoErr = (res, e) =>
  res.status(e.status).json({
    error: e.message,
    code: e.code,
  });
const METODO_INVALIDO = Object.freeze({
  status: 400,
  code: 'metodo_invalido',
  error: 'El método de pago no es válido.',
});
const metodoInvalido = (res) =>
  res.status(METODO_INVALIDO.status).json({
    error: METODO_INVALIDO.error,
    code: METODO_INVALIDO.code,
  });
function conCamposCalculados(rows) {
  const senales = senalesRecurrentes(rows);
  return rows.map((r) => ({
    ...r,
    reservado: esReservado(r),
    recurrente: senales.get(r.id) ?? null,
  }));
}
function virtualesComoFilas(virtuales) {
  if (!virtuales.length) return [];
  const cat = db.prepare('SELECT id, name, color, icon FROM categories WHERE id = ?');
  const usr = db.prepare('SELECT display_name FROM users WHERE id = ?');
  return virtuales.map((v) => {
    const c = v.category_id != null ? cat.get(v.category_id) : null;
    return {
      id: null,
      virtual: true,
      recurring_rule_id: v.rule_id,
      recurring_period: v.period,
      owner_id: v.owner_id,
      owner_name: usr.get(v.owner_id)?.display_name ?? null,
      budget_plan_id: v.budget_plan_id,
      description: v.description,
      date: `${v.period}-01`,
      period: v.period,
      amount_ars: v.amount_ars,
      amount_usd: v.amount_usd,
      origin_currency: v.origin_currency,
      sin_cotizacion: v.sin_cotizacion,
      category_id: v.category_id,
      category_name: c ? c.name : null,
      category_color: c ? c.color : null,
      category_icon: c ? c.icon : null,
      settlement_status: SETTLEMENT_PAGADO,
      payment_method_id: null,
      rule_until_period: v.until_period,
      payment: null,
      payment_label: '',
      reservado: true,
      recurrente: {
        rule_id: v.rule_id,
        until_period: v.until_period,
        status: v.status ?? 'activa',
        kind: 'instancia',
      },
    };
  });
}
const SORT_COLUMNS = {
  date: 't.date DESC, t.created_at DESC',
  amount: 't.amount_ars',
  category: '(c.name IS NULL), c.name COLLATE NOCASE',
};
const ORDER_DIR = {
  asc: 'ASC',
  desc: 'DESC',
};
const ORDER_TIEBREAK = 't.id DESC';
function buildOrderBy(sort, order) {
  const key = Object.prototype.hasOwnProperty.call(SORT_COLUMNS, sort) ? sort : 'date';
  const dir = Object.prototype.hasOwnProperty.call(ORDER_DIR, order) ? ORDER_DIR[order] : 'DESC';
  if (key === 'date') {
    if (dir === 'ASC') return `ORDER BY t.date ASC, t.created_at ASC, ${ORDER_TIEBREAK}`;
    return `ORDER BY t.date DESC, t.created_at DESC, ${ORDER_TIEBREAK}`;
  }
  return `ORDER BY ${SORT_COLUMNS[key]} ${dir}, ${ORDER_TIEBREAK}`;
}
function buildPaymentPayload(row, loggedUserId) {
  if (!row.payment_method_id || !row.pm_type) {
    return {
      payment: null,
      payment_label: '',
    };
  }
  let label = composeLabel({
    type: row.pm_type,
    network: row.pm_network,
    issuer: row.pm_issuer,
    last4: row.pm_last4,
  });
  if (loggedUserId != null && row.pm_user_id !== loggedUserId && row.pm_owner_name) {
    label += ' · ' + row.pm_owner_name;
  }
  const payment = {
    payment_method_id: row.payment_method_id,
    type: row.pm_type,
    network: row.pm_network,
    issuer: row.pm_issuer,
    last4: row.pm_last4,
    owner_id: row.pm_user_id,
    owner_name: row.pm_owner_name,
    label,
  };
  return {
    payment,
    payment_label: label,
  };
}
export { buildOrderBy, SORT_COLUMNS, ORDER_DIR, normalizeOriginCurrency, buildPaymentPayload };
const router = Router();
router.use(requireAuth);
router.get('/', (req, res) => {
  const {
    month,
    year,
    category,
    source,
    page = 1,
    limit = 50,
    duplicates,
    sort,
    order,
    payment_method,
    batch_id,
  } = req.query;
  const uid = req.user.id;
  const batchFilter = batch_id != null && /^\d+$/.test(String(batch_id)) ? Number(batch_id) : null;
  const segment = resolveSegment(req.query, uid);
  const sf = segmentFilterSql(segment, 't');
  let where, params;
  if (batchFilter != null) {
    where = [visibilityFilter(uid, 't'), `t.batch_id = ?`];
    params = [batchFilter];
  } else {
    where = [sf.clause];
    params = [...sf.params];
  }
  if (month && year) {
    where.push(`${effectiveMonthSql('t')} = ?`);
    params.push(`${String(year)}-${String(month).padStart(2, '0')}`);
  }
  if (category === 'none') {
    where.push(`t.category_id IS NULL`);
  } else if (category) {
    where.push(`t.category_id = ?`);
    params.push(category);
  }
  const filtroReservado = payment_method === 'reservado' || payment_method === 'none';
  const filtroPorMetodo = !filtroReservado && !!payment_method && /^\d+$/.test(String(payment_method));
  if (filtroReservado) {
    where.push(reservadoSql('t'));
  } else if (filtroPorMetodo) {
    where.push(`t.payment_method_id = ?`);
    params.push(Number(payment_method));
  }
  if (source) {
    where.push(`t.source = ?`);
    params.push(source);
  }
  if (duplicates === '1') {
    where.push(`t.is_duplicate = 1`);
  } else {
    where.push(`${contableSql('t')}`);
  }
  const offset = (page - 1) * limit;
  const sql = `
    SELECT t.*, c.name as category_name, c.color as category_color, c.icon as category_icon,
           u.display_name as owner_name,
           pm.type AS pm_type, pm.network AS pm_network, pm.issuer AS pm_issuer,
           pm.last4 AS pm_last4, pm.user_id AS pm_user_id, pu.display_name AS pm_owner_name
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    LEFT JOIN users u ON u.id = t.owner_id
    LEFT JOIN payment_methods pm ON pm.id = t.payment_method_id
    LEFT JOIN users pu ON pu.id = pm.user_id
    WHERE ${where.join(' AND ')}
    ${buildOrderBy(sort, order)}
    LIMIT ? OFFSET ?
  `;
  const rows = conCamposCalculados(
    db
      .prepare(sql)
      .all(...params, Number(limit), Number(offset))
      .map((row) => ({
        ...row,
        ...buildPaymentPayload(row, uid),
      })),
  );
  const totalRow = db
    .prepare(
      `SELECT COUNT(*) AS c, COALESCE(SUM(t.amount_ars), 0) AS sum_ars
       FROM transactions t WHERE ${where.join(' AND ')}`,
    )
    .get(...params);
  let virtuales = [];
  if (month && year && batchFilter == null && duplicates !== '1' && !source && !filtroPorMetodo) {
    const mk = `${String(year)}-${String(month).padStart(2, '0')}`;
    virtuales = virtualesDelSegmento(segment, mk).filter((v) => {
      if (category === 'none') return v.category_id == null;
      if (category) return String(v.category_id) === String(category);
      return true;
    });
  }
  const sumVirtual = virtuales.reduce((a, v) => a + v.amount_ars, 0);
  res.json({
    data: rows,
    total: totalRow.c,
    sum_amount_ars: totalRow.sum_ars + sumVirtual,
    virtuales: Number(page) === 1 ? virtualesComoFilas(virtuales) : [],
    virtual_count: virtuales.length,
    sum_virtual_ars: sumVirtual,
    page: Number(page),
    limit: Number(limit),
  });
});
router.get('/duplicates', (req, res) => {
  const uid = req.user.id;
  const rows = db
    .prepare(
      `
    SELECT t.*, c.name as category_name, c.color as category_color, c.icon as category_icon,
           d.description as duplicate_of_description, d.date as duplicate_of_date, d.amount_ars as duplicate_of_amount
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    LEFT JOIN transactions d ON d.id = t.duplicate_of
    WHERE t.is_duplicate = 1 AND ${visibilityFilter(uid, 't')}
    ORDER BY t.created_at DESC
  `,
    )
    .all();
  res.json(rows);
});
router.get('/references', (req, res) => {
  const rows = db
    .prepare(
      `
    SELECT reference, COUNT(*) c FROM transactions
    WHERE owner_id = ? AND reference IS NOT NULL AND TRIM(reference) <> ''
    GROUP BY reference ORDER BY c DESC LIMIT 20
  `,
    )
    .all(req.user.id);
  res.json(rows.map((r) => r.reference));
});
router.get('/:id/propagate-reference/preview', (req, res) => {
  const uid = req.user.id;
  const tx = db.prepare('SELECT * FROM transactions WHERE id = ? AND owner_id = ?').get(req.params.id, uid);
  if (!tx)
    return res.status(404).json({
      error: 'No encontrada o sin permisos',
    });
  const ref = tx.reference && String(tx.reference).trim() ? String(tx.reference).trim() : null;
  if (!ref)
    return res.json({
      count: 0,
    });
  const count = findEqualUnreferenced(uid, tx.description, tx.amount_ars).filter((r) => r.id !== tx.id).length;
  res.json({
    count,
    reference: ref,
  });
});
router.post('/:id/propagate-reference', (req, res, next) => {
  try {
    const uid = req.user.id;
    const tx = db.prepare('SELECT * FROM transactions WHERE id = ? AND owner_id = ?').get(req.params.id, uid);
    if (!tx)
      return res.status(404).json({
        error: 'No encontrada o sin permisos',
      });
    const ref = tx.reference && String(tx.reference).trim() ? String(tx.reference).trim() : null;
    if (!ref)
      return res.status(400).json({
        error: 'El gasto no tiene referencia para propagar',
      });
    const { updated } = propagateReference(uid, tx.description, tx.amount_ars, ref);
    res.json({
      updated,
    });
  } catch (e) {
    next(e);
  }
});
router.get('/reservados', (req, res) => {
  const uid = req.user.id;
  const today = new Date().toISOString().slice(0, 10);
  const month = String(req.query.month || today.slice(5, 7)).padStart(2, '0');
  const year = String(req.query.year || today.slice(0, 4));
  const monthKey = `${year}-${month}`;
  const segment = resolveSegment(req.query, uid);
  const sf = segmentFilterSql(segment, 't');
  const where = `${contableSql('t')} AND ${reservadoSql('t')}
      AND ${effectiveMonthSql('t')} = ? AND ${sf.clause}
  `;
  const params = [monthKey, ...sf.params];
  const rows = conCamposCalculados(
    db
      .prepare(
        `
    SELECT t.*, c.name as category_name, c.color as category_color, c.icon as category_icon,
           u.display_name as owner_name
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    LEFT JOIN users u ON u.id = t.owner_id
    WHERE ${where}
    ORDER BY t.date ASC, t.id ASC
  `,
      )
      .all(...params)
      .map((row) => ({
        ...row,
        payment: null,
        payment_label: '',
      })),
  );
  const tot = db
    .prepare(
      `SELECT COUNT(*) AS c, COALESCE(SUM(t.amount_ars),0) AS s FROM transactions t
    WHERE ${contableSql('t')} AND ${reservadoSql('t')}
      AND ${effectiveMonthSql('t')} = ? AND ${sf.clause}`,
    )
    .get(...params);
  const virtuales = virtualesComoFilas(virtualesDelSegmento(segment, monthKey));
  const data = [
    ...rows.map((r) => ({
      ...r,
      virtual: false,
    })),
    ...virtuales,
  ];
  const sumVirtual = virtuales.reduce((a, v) => a + v.amount_ars, 0);
  res.json({
    data,
    total: tot.c + virtuales.length,
    sum_amount_ars: tot.s + sumVirtual,
    month: Number(month),
    year: Number(year),
  });
});
router.get('/:id', (req, res) => {
  const uid = req.user.id;
  const row = db
    .prepare(
      `
    SELECT t.*, c.name as category_name, c.color as category_color, c.icon as category_icon,
           pm.type AS pm_type, pm.network AS pm_network, pm.issuer AS pm_issuer,
           pm.last4 AS pm_last4, pm.user_id AS pm_user_id, pu.display_name AS pm_owner_name
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    LEFT JOIN payment_methods pm ON pm.id = t.payment_method_id
    LEFT JOIN users pu ON pu.id = pm.user_id
    WHERE t.id = ? AND ${visibilityFilter(uid, 't')}
  `,
    )
    .get(req.params.id);
  if (!row)
    return res.status(404).json({
      error: 'No encontrada',
    });
  const [conCampos] = conCamposCalculados([
    {
      ...row,
      ...buildPaymentPayload(row, uid),
    },
  ]);
  res.json({
    ...conCampos,
    recurrente_disponible: recurrenteDisponible(row),
  });
});
router.post('/', async (req, res, next) => {
  try {
    const { source = 'manual' } = req.body || {};
    if (typeof source !== 'string' && typeof source !== 'number') {
      return res.status(400).json({
        error: 'El origen del gasto (source) no es válido.',
        code: 'source_invalido',
      });
    }
    const { tx, isDuplicate, rule } = await crearGasto(req.user.id, req.body, {
      source,
      origin: 'manual',
      useDefaultPlan: true,
    });
    res.status(201).json({
      ...tx,
      isDuplicate,
      ...(rule
        ? {
            recurring_rule: rule,
          }
        : {}),
    });
  } catch (e) {
    if (e instanceof GastoAltaError) return res.status(e.status).json(e.body);
    if (e instanceof RecurrenteError)
      return res.status(e.status).json({
        error: e.message,
        code: e.code,
      });
    next(e);
  }
});
router.patch('/:id', async (req, res, next) => {
  try {
    const uid = req.user.id;
    const tx = db.prepare(`SELECT * FROM transactions WHERE id = ? AND ${visibilityFilter(uid)}`).get(req.params.id);
    if (!tx || !canEditTransaction(tx, uid))
      return res.status(404).json({
        error: 'No encontrada o sin permisos',
      });
    if (req.body && req.body.budget_plan_id === '') req.body.budget_plan_id = null;
    if (!normalizarMetodoDelBody(req.body)) return metodoInvalido(res);
    const quiereRecurrente = req.body.recurrente === true;
    if (tx.settlement_status === SETTLEMENT_DESCARTADO) {
      if (req.body.payment_method_id != null || quiereRecurrente) return reservadoErr(res, 'descartado');
      delete req.body.payment_method_id;
      if (req.body.is_duplicate !== undefined) {
        if (Number(req.body.is_duplicate) === 0 || req.body.is_duplicate === false) delete req.body.is_duplicate;
        else return reservadoErr(res, 'descartado');
      }
    }
    const pagaDesdeEdicion =
      tx.payment_method_id == null &&
      req.body.payment_method_id != null &&
      tx.settlement_status !== SETTLEMENT_DESCARTADO;
    const pmChanges = req.body.payment_method_id !== undefined && req.body.payment_method_id != tx.payment_method_id;
    const planChanges = req.body.budget_plan_id !== undefined && req.body.budget_plan_id != tx.budget_plan_id;
    if (planChanges && !fundWriteAllowed(uid, req.body.budget_plan_id)) return fundRejected(res);
    if (planChanges && tx.owner_id !== uid) {
      const destino = req.body.budget_plan_id;
      if (destino == null || !isMember(tx.owner_id, Number(destino))) return fundRejected(res);
    }
    if (pmChanges || planChanges) {
      const finalPmId = req.body.payment_method_id !== undefined ? req.body.payment_method_id : tx.payment_method_id;
      const finalPlanId = req.body.budget_plan_id !== undefined ? req.body.budget_plan_id : tx.budget_plan_id;
      if (!paymentMethodAllowed(finalPmId || null, uid, finalPlanId)) return pmRejected(res);
    }
    const fields = [
      'description',
      'date',
      'category_id',
      'subcategory_id',
      'merchant',
      'notes',
      'reference',
      'is_duplicate',
      'payment_method_id',
      'budget_plan_id',
      'period',
    ];
    const updates = [];
    const vals = [];
    for (const f of fields) {
      if (req.body[f] !== undefined) {
        if (f === 'period' && !(req.body.period && /^\d{4}-\d{2}$/.test(req.body.period))) continue;
        if (f === 'reference') {
          const v = req.body.reference && String(req.body.reference).trim() ? String(req.body.reference).trim() : null;
          updates.push('reference = ?');
          vals.push(v);
          continue;
        }
        updates.push(`${f} = ?`);
        vals.push(req.body[f]);
      }
    }
    if (req.body.origin_currency !== undefined) {
      updates.push('origin_currency = ?');
      vals.push(normalizeOriginCurrency(req.body.origin_currency));
    }
    if (req.body.budget_plan_id !== undefined) {
      updates.push('visibility = ?');
      vals.push(deriveVisibility(req.body.budget_plan_id));
    }
    if (req.body.payment_method_id !== undefined && req.body.notes === undefined) {
      const finalPlanId = req.body.budget_plan_id !== undefined ? req.body.budget_plan_id : tx.budget_plan_id;
      const pmName = paymentMethodName(req.body.payment_method_id, uid, finalPlanId);
      if (pmName != null) {
        updates.push('notes = ?');
        vals.push(pmName);
      }
    }
    const finalDate = req.body.date ?? tx.date;
    const dateChanged = req.body.date !== undefined && req.body.date !== tx.date;
    const prevCurrency = normalizeOriginCurrency(tx.origin_currency);
    const finalCurrency =
      req.body.origin_currency !== undefined ? normalizeOriginCurrency(req.body.origin_currency) : prevCurrency;
    const currencyChanged = finalCurrency !== prevCurrency;
    const inputAmount = req.body.amount_ars !== undefined ? req.body.amount_ars : null;
    let arsFinal = tx.amount_ars;
    if (finalCurrency === 'USD') {
      const finalUsd = inputAmount != null ? inputAmount : prevCurrency === 'USD' ? tx.amount_usd : tx.amount_ars;
      const usdChanged =
        inputAmount != null && Number(inputAmount) !== Number(prevCurrency === 'USD' ? tx.amount_usd : tx.amount_ars);
      if (usdChanged || currencyChanged) {
        const rate = await getRateForDate(finalDate);
        const frozenArs = computeAmountArs(finalUsd, rate);
        if (frozenArs == null) {
          return res.status(422).json({
            code: 'no_rate_for_usd',
            error: 'No hay cotización del dólar para esa fecha; cárgalo en pesos o elige una fecha con cotización.',
          });
        }
        updates.push('amount_ars = ?');
        vals.push(frozenArs);
        updates.push('amount_usd = ?');
        vals.push(finalUsd);
        arsFinal = frozenArs;
      } else if (inputAmount != null) {
        updates.push('amount_usd = ?');
        vals.push(finalUsd);
      }
    } else {
      const finalArs = inputAmount != null ? inputAmount : tx.amount_ars;
      const arsChanged = inputAmount != null && Number(inputAmount) !== Number(tx.amount_ars);
      if (inputAmount != null) {
        updates.push('amount_ars = ?');
        vals.push(finalArs);
        arsFinal = Number(finalArs);
      }
      if (arsChanged || dateChanged || currencyChanged) {
        const usdRate = await getRateForDate(finalDate);
        const usd = computeAmountUsd(finalArs, usdRate);
        updates.push('amount_usd = ?');
        vals.push(usd);
      }
    }
    if (updates.length && tx.settlement_status === SETTLEMENT_RESERVADO) {
      updates.push('settlement_status = ?');
      vals.push(SETTLEMENT_PAGADO);
    }
    if (pagaDesdeEdicion) {
      if (tx.settlement_status !== SETTLEMENT_RESERVADO) {
        updates.push('settlement_status = ?');
        vals.push(SETTLEMENT_PAGADO);
      }
      if (tx.period == null && req.body.period === undefined) {
        updates.push('period = ?');
        vals.push(tx.date.slice(0, 7));
      }
      if (tx.dedup_hash == null) {
        const merchantFinal = req.body.merchant !== undefined ? req.body.merchant : tx.merchant;
        const descFinal = req.body.description !== undefined ? req.body.description : tx.description;
        updates.push('dedup_hash = ?');
        vals.push(buildDedupHash(finalDate, arsFinal, merchantFinal || descFinal));
      }
    }
    if (!updates.length && !quiereRecurrente)
      return res.status(400).json({
        error: 'Nada que actualizar',
      });
    let recurringRule = null;
    db.transaction(() => {
      if (updates.length) {
        updates.push(`updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`);
        db.prepare(`UPDATE transactions SET ${updates.join(', ')} WHERE id = ?`).run(...vals, tx.id);
      }
      if (quiereRecurrente) {
        recurringRule = crearReglaDesdeGasto(
          uid,
          db.prepare('SELECT * FROM transactions WHERE id = ?').get(tx.id),
          new Date(),
          {
            exigirQueSume: true,
          },
        );
      }
    })();
    if (req.body.category_id && req.body.category_id !== tx.category_id) {
      db.prepare(
        'INSERT INTO correction_examples (raw_text, original_category_id, corrected_category_id, merchant) VALUES (?, ?, ?, ?)',
      ).run(tx.description, tx.category_id, req.body.category_id, tx.merchant);
    }
    if (req.body.reference !== undefined) {
      const refFinal =
        req.body.reference && String(req.body.reference).trim() ? String(req.body.reference).trim() : null;
      if (refFinal) {
        const descFinal = req.body.description !== undefined ? req.body.description : tx.description;
        const amountFinal = req.body.amount_ars !== undefined ? req.body.amount_ars : tx.amount_ars;
        learnReference(descFinal, refFinal, uid, amountFinal);
      }
    }
    const fila = db.prepare('SELECT * FROM transactions WHERE id = ?').get(tx.id);
    res.json(
      recurringRule
        ? {
            ...fila,
            recurring_rule: recurringRule,
          }
        : fila,
    );
  } catch (e) {
    if (e instanceof RecurrenteError)
      return res.status(e.status).json({
        error: e.message,
        code: e.code,
      });
    next(e);
  }
});
router.post('/:id/pagar', async (req, res, next) => {
  try {
    const uid = req.user.id;
    const tx = db.prepare(`SELECT * FROM transactions WHERE id = ? AND ${visibilityFilter(uid)}`).get(req.params.id);
    if (!tx || !canEditTransaction(tx, uid))
      return res.status(404).json({
        error: 'No encontrada o sin permisos',
      });
    const body = req.body || {};
    validarPago(tx, uid, body);
    const rate = await getRateForDate(fechaDePago(body));
    res.json(pagarReservado(tx, uid, body, rate));
  } catch (e) {
    if (e instanceof PagoError) return pagoErr(res, e);
    next(e);
  }
});
router.post('/:id/review', async (req, res, next) => {
  try {
    const uid = req.user.id;
    const tx = db
      .prepare(
        `
      SELECT t.*, c.name as category_name, c.icon as category_icon
      FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
      WHERE t.id = ? AND ${visibilityFilter(uid, 't')}
    `,
      )
      .get(req.params.id);
    if (!tx)
      return res.status(404).json({
        error: 'No encontrada',
      });
    const review = await reviewTransaction(tx);
    res.json(review);
  } catch (e) {
    next(e);
  }
});
router.delete('/:id', (req, res, next) => {
  try {
    const uid = req.user.id;
    const tx = db.prepare(`SELECT * FROM transactions WHERE id = ? AND ${visibilityFilter(uid)}`).get(req.params.id);
    if (!tx || !canEditTransaction(tx, uid))
      return res.status(404).json({
        error: 'No encontrada o sin permisos',
      });
    deleteTx(tx.id, tx.owner_id);
    res.json({
      ok: true,
    });
  } catch (e) {
    next(e);
  }
});
router.post('/:id/confirm-duplicate', (req, res, next) => {
  try {
    const uid = req.user.id;
    const { action } = req.body;
    const tx = db.prepare(`SELECT * FROM transactions WHERE id = ? AND ${visibilityFilter(uid)}`).get(req.params.id);
    if (!tx || !canEditTransaction(tx, uid))
      return res.status(404).json({
        error: 'No encontrada o sin permisos',
      });
    if (action === 'delete') {
      deleteTx(tx.id, tx.owner_id);
    } else {
      db.prepare('UPDATE transactions SET is_duplicate = 0, duplicate_of = NULL WHERE id = ?').run(tx.id);
    }
    res.json({
      ok: true,
    });
  } catch (e) {
    next(e);
  }
});
export default router;
