import db from '../db/connection.js';
import { buildDedupHash } from './deduplication.js';
import { computeAmountUsd, computeAmountArs } from './dolarService.js';
import { composeLabel } from './paymentMethodLabel.js';
import { resolvePaymentMethod, PM_NOT_ALLOWED } from './paymentMethodAccess.js';
import { SETTLEMENT_PAGADO, SETTLEMENT_DESCARTADO, SETTLEMENT_VIGENTES } from './contableFilter.js';
export const PAGO_ERR = Object.freeze({
  no_es_reservado: {
    status: 409,
    code: 'no_es_reservado',
    error: 'Este gasto ya está pagado.',
  },
  descartado: {
    status: 409,
    code: 'gasto_descartado',
    error: 'Este gasto está descartado: no se paga ni lleva método.',
  },
  metodo_requerido: {
    status: 400,
    code: 'metodo_requerido',
    error: 'Elige con qué lo pagaste.',
  },
  monto_invalido: {
    status: 400,
    code: 'monto_invalido',
    error: 'El monto tiene que ser un número mayor que cero.',
  },
  pm_no_permitido: {
    status: PM_NOT_ALLOWED.status,
    code: PM_NOT_ALLOWED.code,
    error: PM_NOT_ALLOWED.error,
  },
  sin_cotizacion: {
    status: 422,
    code: 'no_rate_for_usd',
    error: 'No hay cotización del dólar para esa fecha; cárgalo en pesos o elige una fecha con cotización.',
  },
});
export class PagoError extends Error {
  constructor({ status, code, error }) {
    super(error);
    this.status = status;
    this.code = code;
  }
}
const fallar = (k) => {
  throw new PagoError(PAGO_ERR[k]);
};
const RE_FECHA = /^\d{4}-\d{2}-\d{2}$/;
const RE_MES = /^\d{4}-\d{2}$/;
const moneda = (v) => (v === 'USD' ? 'USD' : 'ARS');
export function fechaDePago(body = {}, now = new Date()) {
  return typeof body.date === 'string' && RE_FECHA.test(body.date) ? body.date : now.toISOString().slice(0, 10);
}
export function validarPago(tx, uid, body = {}) {
  if (tx.settlement_status === SETTLEMENT_DESCARTADO) fallar('descartado');
  if (tx.payment_method_id != null) fallar('no_es_reservado');
  const pmId = Number(body.payment_method_id);
  if (body.payment_method_id == null || !Number.isSafeInteger(pmId) || pmId <= 0) fallar('metodo_requerido');
  const pm = resolvePaymentMethod(pmId, uid, tx.budget_plan_id);
  if (!pm) fallar('pm_no_permitido');
  if (body.amount_ars !== undefined && !(Number.isFinite(Number(body.amount_ars)) && Number(body.amount_ars) > 0)) {
    fallar('monto_invalido');
  }
  return {
    pmId,
    pm,
  };
}
export function pagarReservado(tx, uid, body = {}, rate = null, { now = new Date(), dedupHash = null } = {}) {
  const { pmId, pm } = validarPago(tx, uid, body);
  const payDate = fechaDePago(body, now);
  const finalPeriod =
    typeof body.period === 'string' && RE_MES.test(body.period) ? body.period : tx.period || tx.date.slice(0, 7);
  const currency = body.origin_currency !== undefined ? moneda(body.origin_currency) : moneda(tx.origin_currency);
  let ars, usd;
  if (currency === 'USD') {
    usd =
      body.amount_ars !== undefined
        ? Number(body.amount_ars)
        : moneda(tx.origin_currency) === 'USD'
          ? tx.amount_usd
          : tx.amount_ars;
    ars = computeAmountArs(usd, rate);
    if (ars == null) fallar('sin_cotizacion');
  } else {
    ars = body.amount_ars !== undefined ? Number(body.amount_ars) : tx.amount_ars;
    usd = computeAmountUsd(ars, rate);
  }
  const hash = dedupHash || buildDedupHash(payDate, ars, tx.merchant || tx.description);
  const existing = db
    .prepare('SELECT id FROM transactions WHERE dedup_hash = ? AND owner_id = ? AND id <> ?')
    .get(hash, tx.owner_id, tx.id);
  const vigentes = SETTLEMENT_VIGENTES.map((s) => `'${s}'`).join(',');
  const info = db
    .prepare(
      `
    UPDATE transactions
       SET settlement_status = '${SETTLEMENT_PAGADO}', payment_method_id = ?, notes = ?,
           date = ?, period = ?, amount_ars = ?, amount_usd = ?, origin_currency = ?,
           dedup_hash = ?, is_duplicate = ?, duplicate_of = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ? AND payment_method_id IS NULL AND settlement_status IN (${vigentes})
  `,
    )
    .run(
      pmId,
      composeLabel(pm) ?? tx.notes ?? null,
      payDate,
      finalPeriod,
      ars,
      usd,
      currency,
      hash,
      existing ? 1 : 0,
      existing ? existing.id : null,
      tx.id,
    );
  if (info.changes === 0) fallar('no_es_reservado');
  return {
    ...db.prepare('SELECT * FROM transactions WHERE id = ?').get(tx.id),
    isDuplicate: !!existing,
  };
}
