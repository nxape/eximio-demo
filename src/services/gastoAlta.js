import db from '../db/connection.js';
import { buildDedupHash } from './deduplication.js';
import { getRateForDate, computeAmountUsd, computeAmountArs } from './dolarService.js';
import { getDefaultPlanId, deriveVisibility } from './budgetPlanService.js';
import { crearReglaDesdeGasto } from './recurringRules.js';
import { installmentDate } from './dateUtils.js';
import { composeLabel } from './paymentMethodLabel.js';
import { learnReference } from './referenceLearning.js';
import { SETTLEMENT_PAGADO, SETTLEMENT_RESERVADO } from './contableFilter.js';
import {
  resolvePaymentMethod,
  paymentMethodAllowed,
  PM_NOT_ALLOWED,
  fundWriteAllowed,
  FUND_NOT_FOUND,
} from './paymentMethodAccess.js';
export class GastoAltaError extends Error {
  constructor(status, body) {
    super(body.code || body.error);
    this.name = 'GastoAltaError';
    this.status = status;
    this.code = body.code || null;
    this.body = body;
  }
}
const fail = (status, body) => {
  throw new GastoAltaError(status, body);
};
const METODO_INVALIDO = Object.freeze({
  error: 'El método de pago no es válido.',
  code: 'metodo_invalido',
});
const SETTLEMENT_INVALIDO = Object.freeze({
  error: "settlement_status sólo puede ser 'pagado' o 'reservado'.",
  code: 'settlement_status_invalido',
});
const RESERVADO_CON_METODO = Object.freeze({
  error: 'Un gasto reservado todavía no se pagó: va sin método de pago.',
  code: 'reservado_con_metodo',
});
const REQUERIDOS = Object.freeze({
  error: 'date, description y amount_ars son requeridos',
});
const NO_RATE_FOR_USD = Object.freeze({
  code: 'no_rate_for_usd',
  error: 'No hay cotización del dólar para esa fecha; cárgalo en pesos o elige una fecha con cotización.',
});
export function normalizarMetodoDelBody(body) {
  if (!body || body.payment_method_id === undefined) return true;
  const v = body.payment_method_id;
  if (v === null || v === '') {
    body.payment_method_id = null;
    return true;
  }
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
  if (!(Number.isSafeInteger(n) && n > 0)) return false;
  body.payment_method_id = n;
  return true;
}
export function normalizeOriginCurrency(v) {
  return v === 'USD' ? 'USD' : 'ARS';
}
export async function crearGasto(
  userId,
  input,
  { source = 'manual', origin = 'manual', useDefaultPlan = true, extraTx = null } = {},
) {
  const body =
    input && typeof input === 'object'
      ? {
          ...input,
        }
      : {};
  if (body.budget_plan_id === '') body.budget_plan_id = null;
  if (!normalizarMetodoDelBody(body)) fail(400, METODO_INVALIDO);
  const {
    date,
    description,
    amount_ars,
    category_id,
    subcategory_id,
    merchant,
    notes,
    reference,
    raw_text,
    payment_method_id,
    budget_plan_id,
    period,
    installment_current,
    installment_total,
    start_date,
    origin_currency,
    settlement_status,
    recurrente,
  } = body;
  if (!date || !description || amount_ars == null) fail(400, REQUERIDOS);
  if (
    settlement_status !== undefined &&
    settlement_status !== null &&
    settlement_status !== SETTLEMENT_PAGADO &&
    settlement_status !== SETTLEMENT_RESERVADO
  ) {
    fail(400, SETTLEMENT_INVALIDO);
  }
  if (settlement_status === SETTLEMENT_RESERVADO && payment_method_id) fail(400, RESERVADO_CON_METODO);
  let txDate = date;
  if (installment_current && start_date) {
    txDate = installmentDate(start_date, installment_current);
  }
  const planId = budget_plan_id != null ? budget_plan_id : useDefaultPlan ? getDefaultPlanId(userId) : null;
  if (!fundWriteAllowed(userId, planId))
    fail(404, {
      error: FUND_NOT_FOUND.error,
      code: FUND_NOT_FOUND.code,
    });
  const pmId = payment_method_id || null;
  if (!paymentMethodAllowed(pmId, userId, planId))
    fail(403, {
      error: PM_NOT_ALLOWED.error,
      code: PM_NOT_ALLOWED.code,
    });
  const pm = resolvePaymentMethod(pmId, userId, planId);
  const pmName = pm ? composeLabel(pm) : null;
  const finalNotes = pmName ?? (notes || null);
  const visibility = deriveVisibility(planId);
  const finalReference = reference && String(reference).trim() ? String(reference).trim() : null;
  const finalPeriod = period && /^\d{4}-\d{2}$/.test(period) ? period : txDate.slice(0, 7);
  const originCurrency = normalizeOriginCurrency(origin_currency);
  const rate = await getRateForDate(txDate);
  let finalAmountArs, finalAmountUsd;
  if (originCurrency === 'USD') {
    finalAmountUsd = amount_ars;
    finalAmountArs = computeAmountArs(finalAmountUsd, rate);
    if (finalAmountArs == null) fail(422, NO_RATE_FOR_USD);
  } else {
    finalAmountArs = amount_ars;
    finalAmountUsd = computeAmountUsd(finalAmountArs, rate);
  }
  const dedup_hash = buildDedupHash(txDate, finalAmountArs, merchant || description);
  const existing = db
    .prepare('SELECT id FROM transactions WHERE dedup_hash = ? AND owner_id = ?')
    .get(dedup_hash, userId);
  let rule = null;
  const txId = db.transaction(() => {
    const batchId = db
      .prepare(`INSERT INTO load_batches (owner_id, source, origin, rows_read) VALUES (?, ?, ?, 1)`)
      .run(userId, source || 'manual', origin).lastInsertRowid;
    const result = db
      .prepare(
        `
      INSERT INTO transactions (owner_id, visibility, date, description, amount_ars, amount_usd,
        category_id, subcategory_id, source, merchant, notes, reference, raw_text, dedup_hash,
        payment_method_id, budget_plan_id, period, origin_currency, numero_cuota_documento, is_duplicate, duplicate_of,
        approval_status, hold_reason, batch_id, settlement_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'aprobada', NULL, ?, ?)
    `,
      )
      .run(
        userId,
        visibility,
        txDate,
        description,
        finalAmountArs,
        finalAmountUsd,
        category_id || null,
        subcategory_id || null,
        source,
        merchant || null,
        finalNotes,
        finalReference,
        raw_text || null,
        dedup_hash,
        pmId,
        planId || null,
        finalPeriod,
        originCurrency,
        installment_total && installment_total > 1 ? installment_current || null : null,
        existing ? 1 : 0,
        existing ? existing.id : null,
        batchId,
        SETTLEMENT_PAGADO,
      );
    const id = result.lastInsertRowid;
    if (finalReference) learnReference(description, finalReference, userId, amount_ars);
    if (recurrente === true) {
      rule = crearReglaDesdeGasto(userId, db.prepare('SELECT * FROM transactions WHERE id = ?').get(id));
    }
    if (extraTx)
      extraTx({
        id: Number(id),
        isDuplicate: !!existing,
      });
    return id;
  })();
  const tx = db.prepare('SELECT * FROM transactions WHERE id = ?').get(txId);
  return {
    tx,
    isDuplicate: !!existing,
    rule,
  };
}
