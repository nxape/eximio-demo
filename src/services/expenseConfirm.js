import db from '../db/connection.js';
import { buildDedupHash } from './deduplication.js';
import { getRateForDate, computeAmountUsd, computeAmountArs } from './dolarService.js';
import { resolveInstallmentDates } from './dateUtils.js';
import { composeLabel } from './paymentMethodLabel.js';
import { resolveFundIdOrDefault, deriveVisibility } from './budgetPlanService.js';
import { resolvePaymentMethod, fundWriteAllowed } from './paymentMethodAccess.js';
import { isRowIncomplete } from './extractionSanitizer.js';
import { learnReference } from './referenceLearning.js';
import { decideApproval, HOLD_REASONS } from './contableFilter.js';
export const RESOLUCIONES = Object.freeze({
  DISTINTO: 'distinto',
  REINTEGRO: 'reintegro',
});
export class HoldSinDecision extends Error {
  constructor(items) {
    super('Hay filas que necesitan una decisión antes de guardar');
    this.name = 'HoldSinDecision';
    this.items = items;
  }
}
export function evaluarRetencion(r, resolucion) {
  const dec = resolucion && typeof resolucion === 'object' ? resolucion : {};
  let rastro = null;
  let fila = {
    amount_ars: r.amount_ars,
    payment_method_id: r.payment_method_id,
    period: r.period,
    is_duplicate: r.existing_id ? 1 : 0,
  };
  for (let i = 0; i < 4; i++) {
    const { approval_status, hold_reason } = decideApproval(fila);
    if (approval_status === 'aprobada')
      return {
        ok: true,
        hold_reason: rastro,
      };
    if (hold_reason === HOLD_REASONS.NEGATIVO && dec.negativo === RESOLUCIONES.REINTEGRO) {
      rastro = rastro || hold_reason;
      fila = {
        ...fila,
        amount_ars: 0,
      };
      continue;
    }
    if (
      hold_reason === HOLD_REASONS.DUPLICADO &&
      dec.duplicado === RESOLUCIONES.DISTINTO &&
      Array.isArray(dec.vs_ids) &&
      dec.vs_ids.map(Number).includes(Number(r.existing_id))
    ) {
      rastro = rastro || hold_reason;
      fila = {
        ...fila,
        is_duplicate: 0,
      };
      continue;
    }
    return {
      ok: false,
      motivo: hold_reason,
    };
  }
  return {
    ok: false,
    motivo: 'desconocido',
  };
}
export async function deriveRows(kept) {
  return Promise.all(
    (Array.isArray(kept) ? kept : []).map(async (tx) => {
      const { date: txDate, start_date } =
        tx.installment_total && tx.installment_total > 1
          ? resolveInstallmentDates({
              ...tx,
              date: tx.start_date || tx.date,
            })
          : {
              date: tx.date,
              start_date: tx.start_date || tx.date,
            };
      const rate = await getRateForDate(txDate);
      const originCurrency = tx.origin_currency === 'USD' ? 'USD' : 'ARS';
      let amountArs,
        amountUsd,
        skip = false;
      if (originCurrency === 'USD') {
        amountUsd = tx.amount_ars;
        amountArs = computeAmountArs(amountUsd, rate);
        if (amountArs == null) skip = true;
      } else {
        amountArs = tx.amount_ars;
        amountUsd = computeAmountUsd(amountArs, rate);
      }
      const hash = skip
        ? null
        : buildDedupHash(txDate, amountArs, tx.merchant || tx.description, tx.installment_current);
      return {
        date: txDate,
        start_date,
        origin_currency: originCurrency,
        amount_ars: amountArs,
        amount_usd: amountUsd,
        dedup_hash: hash,
        skip,
      };
    }),
  );
}
export async function confirmPreviewRows(rows, userId, opts = {}) {
  const kept = (Array.isArray(rows) ? rows : []).filter((tx) => tx.include !== false);
  if (!kept.length)
    return {
      saved: 0,
      ids: [],
      skipped_no_rate: [],
      batch_id: null,
    };
  const bad = [];
  kept.forEach((tx, index) => {
    const r = isRowIncomplete(tx);
    if (r.incomplete)
      bad.push({
        index,
        missing: r.missing,
      });
  });
  if (bad.length > 0)
    return {
      incomplete: bad,
    };
  if (opts.estricto) {
    const sinMetodo = kept
      .map((tx, index) =>
        tx.payment_method_id
          ? null
          : {
              index,
            },
      )
      .filter(Boolean);
    if (sinMetodo.length)
      return {
        sinMetodo,
      };
  }
  const resolvedPlans = [];
  for (const tx of kept) {
    const fund = resolveFundIdOrDefault(
      {
        budget_plan_id: tx.budget_plan_id,
      },
      userId,
    );
    if (fund.mode === 'invalid')
      return {
        fundError: {
          status: 400,
          error: `${fund.key} inválido`,
        },
      };
    resolvedPlans.push(fund.mode === 'fund' ? fund.id : null);
  }
  if (resolvedPlans.some((planId) => !fundWriteAllowed(userId, planId)))
    return {
      fundError: {
        ...FUND_NOT_FOUND,
      },
    };
  const pmBad = [];
  kept.forEach((tx, index) => {
    const pmId = tx.payment_method_id || null;
    if (pmId && !resolvePaymentMethod(pmId, userId, resolvedPlans[index])) pmBad.push(index);
  });
  if (pmBad.length)
    return {
      pmError: {
        ...PM_NOT_ALLOWED,
        rows: pmBad,
      },
    };
  const insertTx = db.prepare(`
    INSERT INTO transactions (owner_id, visibility, date, description, amount_ars, amount_usd,
      category_id, subcategory_id, source, merchant, notes, reference, payment_method_id, budget_plan_id,
      period, origin_currency, numero_cuota_documento, dedup_hash, is_duplicate, duplicate_of,
      approval_status, hold_reason, batch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const pmName = (pmId, planId) => {
    const pm = resolvePaymentMethod(pmId, userId, planId);
    return pm ? composeLabel(pm) : null;
  };
  const derived = await deriveRows(kept);
  const skipped_no_rate = [];
  kept.forEach((tx, i) => {
    if (derived[i].skip)
      skipped_no_rate.push({
        index: i,
        description: tx.description,
      });
  });
  if (opts.estricto && skipped_no_rate.length)
    return {
      sinTasa: skipped_no_rate,
    };
  const sinPendiente = !!opts.estricto;
  const existingStmt = db.prepare('SELECT id FROM transactions WHERE dedup_hash = ? AND owner_id = ?');
  const periodOf = (tx, d) => (tx.period && /^\d{4}-\d{2}$/.test(tx.period) ? tx.period : d.date.slice(0, 7));
  const evaluar = () => {
    const faltan = [];
    const vistos = new Map();
    const rastros = kept.map((tx, i) => {
      const d = derived[i];
      if (d.skip) return null;
      const existing = existingStmt.get(d.dedup_hash, userId);
      const ev = evaluarRetencion(
        {
          amount_ars: d.amount_ars,
          payment_method_id: tx.payment_method_id || null,
          period: periodOf(tx, d),
          existing_id: existing ? existing.id : null,
        },
        tx.resolucion,
      );
      if (!ev.ok) {
        faltan.push({
          index: i,
          motivo: ev.motivo,
          existing_id: existing ? existing.id : null,
        });
        return null;
      }
      const primera = vistos.get(d.dedup_hash);
      if (primera == null) vistos.set(d.dedup_hash, i);
      else if (tx.resolucion?.duplicado !== RESOLUCIONES.DISTINTO) {
        faltan.push({
          index: i,
          motivo: HOLD_REASONS.DUPLICADO,
          existing_id: null,
          mismo_lote_que: primera,
        });
        return null;
      } else return ev.hold_reason || HOLD_REASONS.DUPLICADO;
      return ev.hold_reason;
    });
    return {
      faltan,
      rastros,
    };
  };
  if (sinPendiente) {
    const pre = evaluar();
    if (pre.faltan.length)
      return {
        needsDecision: pre.faltan,
      };
  }
  let batchIdOut = null;
  let savedIds;
  try {
    savedIds = db.transaction(() => {
      let rastros = null;
      if (sinPendiente) {
        const ev = evaluar();
        if (ev.faltan.length) throw new HoldSinDecision(ev.faltan);
        rastros = ev.rastros;
      }
      const batchId = db
        .prepare(`INSERT INTO load_batches (owner_id, source, origin, rows_read) VALUES (?, ?, ?, ?)`)
        .run(userId, kept[0]?.source || 'chat', opts.origin || 'chat', rows.length).lastInsertRowid;
      batchIdOut = batchId;
      let pendientesIniciales = 0;
      const ids = kept
        .map((tx, i) => {
          const d = derived[i];
          if (d.skip) return null;
          const planId = resolvedPlans[i];
          const pmId = tx.payment_method_id || null;
          const categoryId = tx.category_id ?? tx.suggested_category_id ?? null;
          const subcategoryId = tx.subcategory_id ?? tx.suggested_subcategory_id ?? null;
          const periodVal = tx.period && /^\d{4}-\d{2}$/.test(tx.period) ? tx.period : d.date.slice(0, 7);
          const refVal = tx.reference && String(tx.reference).trim() ? String(tx.reference).trim() : null;
          let approval_status, hold_reason, isDup, duplicateOf;
          if (sinPendiente) {
            approval_status = 'aprobada';
            hold_reason = rastros[i];
            isDup = 0;
            duplicateOf = null;
          } else {
            const existing = existingStmt.get(d.dedup_hash, userId);
            isDup = existing ? 1 : 0;
            duplicateOf = existing ? existing.id : null;
            ({ approval_status, hold_reason } = decideApproval({
              amount_ars: d.amount_ars,
              payment_method_id: pmId,
              period: periodVal,
              is_duplicate: isDup,
            }));
            if (approval_status !== 'aprobada') pendientesIniciales++;
          }
          const result = insertTx.run(
            userId,
            deriveVisibility(planId),
            d.date,
            tx.description,
            d.amount_ars,
            d.amount_usd,
            categoryId,
            subcategoryId,
            tx.source || 'chat',
            tx.merchant || null,
            pmName(pmId, planId) ?? (tx.notes || null),
            refVal,
            pmId,
            planId,
            periodVal,
            d.origin_currency,
            tx.installment_total && tx.installment_total > 1 ? tx.installment_current || null : null,
            d.dedup_hash,
            isDup,
            duplicateOf,
            approval_status,
            hold_reason,
            batchId,
          );
          const newId = result.lastInsertRowid;
          if (refVal) learnReference(tx.description, refVal, userId, tx.amount_ars);
          return newId;
        })
        .filter((id) => id != null);
      db.prepare(`UPDATE load_batches SET pendientes_iniciales = ? WHERE id = ?`).run(pendientesIniciales, batchId);
      if (typeof opts.claim === 'function')
        opts.claim({
          batchId,
          ids,
        });
      return ids;
    })();
  } catch (e) {
    if (e instanceof HoldSinDecision)
      return {
        needsDecision: e.items,
      };
    throw e;
  }
  return {
    saved: savedIds.length,
    ids: savedIds,
    skipped_no_rate,
    batch_id: batchIdOut,
  };
}
