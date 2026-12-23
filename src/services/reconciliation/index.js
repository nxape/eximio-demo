import db from '../../db/connection.js';
import { extractStatement } from './extract.js';
import { matchStatement } from './match.js';
import { checkIntegrity } from './integrity.js';
import { deriveQuestions, OTROS_CATEGORY_ID } from './questions.js';
import { effectiveMonthSql, addMonths } from '../dateUtils.js';
import { composeLabel } from '../paymentMethodLabel.js';
import { contableSql } from '../contableFilter.js';
import { readScopeSqlNamed } from '../readScope.js';
export { OTROS_CATEGORY_ID };
export function periodToYearMonth(period) {
  const m = String(period || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) throw new PeriodError(`period inválido: ${period}`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12) throw new PeriodError(`period inválido: ${period}`);
  return {
    year,
    month,
  };
}
export class PeriodError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PeriodError';
    this.code = 'invalid_period';
  }
}
export function existingTxFor(paymentMethodId, period, userId) {
  const eff = effectiveMonthSql('t');
  return db
    .prepare(
      `
      SELECT t.id, t.owner_id, t.visibility, t.date, t.description, t.amount_ars, t.amount_usd,
             t.origin_currency, t.category_id, t.budget_plan_id, t.payment_method_id, t.period,
             t.reference, t.notes, t.merchant,
             t.numero_cuota_documento
      FROM transactions t
      WHERE t.payment_method_id = @pmId
        AND ${eff} = @period
        AND ${contableSql('t')}
        AND ${readScopeSqlNamed('t')}
      ORDER BY t.date, t.id
    `,
    )
    .all({
      pmId: paymentMethodId,
      period,
      userId,
    });
}
export function resolveChosenCard(paymentMethodId, userId) {
  const pm = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(paymentMethodId);
  if (!pm) return null;
  if (pm.user_id !== userId) return null;
  return pm;
}
export function checkStatementCard(hints, chosen) {
  const declared = (hints?.last4 || []).filter(Boolean);
  const declaredIssuer = hints?.issuer || null;
  const cardLast4 = chosen?.last4 == null ? '' : String(chosen.last4).trim();
  const cardIssuer = chosen?.issuer == null ? '' : String(chosen.issuer).trim();
  const label = [cardIssuer, cardLast4].filter(Boolean).join(' ···') || `pm${chosen?.id}`;
  if (!declared.length && !declaredIssuer) {
    return {
      ok: null,
      mismatch: false,
      message: null,
      declared: [],
      expected: cardLast4 || null,
    };
  }
  if (/^\d{4}$/.test(cardLast4)) {
    if (declared.includes(cardLast4)) {
      return {
        ok: true,
        mismatch: false,
        message: null,
        declared,
        expected: cardLast4,
      };
    }
    if (declared.length) {
      return {
        ok: false,
        mismatch: true,
        declared,
        expected: cardLast4,
        message:
          `Este resumen es de la tarjeta ···${declared.join(' / ···')}` +
          (declaredIssuer ? ` (${declaredIssuer})` : '') +
          `, pero elegiste ${label}. Cambiá la tarjeta y volvé a subirlo.`,
      };
    }
  }
  if (declaredIssuer && cardIssuer) {
    const norm = (x) => x.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const a = norm(declaredIssuer),
      b = norm(cardIssuer);
    if (a.includes(b) || b.includes(a)) {
      return {
        ok: true,
        mismatch: false,
        message: null,
        declared,
        expected: cardIssuer,
      };
    }
    return {
      ok: false,
      mismatch: true,
      declared,
      expected: cardIssuer,
      message:
        `Este resumen parece de ${declaredIssuer}` +
        (declared.length ? ` (tarjeta ···${declared.join(' / ···')})` : '') +
        `, pero elegiste ${label}. Cambiá la tarjeta y volvé a subirlo.`,
    };
  }
  return {
    ok: null,
    mismatch: false,
    message: null,
    declared,
    expected: cardLast4 || cardIssuer || null,
  };
}
function userCreditCards(userId) {
  return db
    .prepare("SELECT * FROM payment_methods WHERE user_id = ? AND type = 'credito' AND is_active = 1 ORDER BY id")
    .all(userId);
}
export function toSuggestedRow(line, chosen, period) {
  const isCargo = line.line_type === 'cargo';
  const row = {
    include: true,
    date: line.date,
    description: line.description,
    amount_ars: line.amount_ars,
    origin_currency: line.origin_currency || 'ARS',
    payment_method_id: chosen ? chosen.id : null,
    period,
    category_id: isCargo ? OTROS_CATEGORY_ID : null,
    source: 'import',
  };
  if (row.origin_currency === 'USD' && line.amount_usd != null) {
    row.amount_ars = line.amount_usd;
  }
  if (line.installment_current != null && line.installment_total != null && line.installment_total > 1) {
    row.installment_current = line.installment_current;
    row.installment_total = line.installment_total;
    if (line.date) row.start_date = addMonths(line.date, -(Number(line.installment_current) - 1));
  }
  if (line.holder_name) row.notes = `Titular: ${line.holder_name}`;
  return row;
}
export async function analyze(input, userId) {
  const { file, payment_method_id, period } = input || {};
  periodToYearMonth(period);
  const chosen = resolveChosenCard(payment_method_id, userId);
  if (!chosen) {
    const err = new Error('Tarjeta no encontrada');
    err.code = 'card_not_found';
    throw err;
  }
  const { statement_lines, declared_subtotals, extraction } = await extractStatement(file, {
    period,
  });
  const cardCheck = checkStatementCard(extraction?.diagnostics?.card_hints, chosen);
  if (cardCheck.mismatch) {
    const err = new Error(cardCheck.message);
    err.code = 'card_mismatch';
    err.details = cardCheck;
    throw err;
  }
  const existing = existingTxFor(payment_method_id, period, userId);
  const matched = matchStatement(statement_lines, existing);
  const integrity = checkIntegrity(statement_lines, declared_subtotals);
  const questions = deriveQuestions(
    statement_lines,
    chosen,
    userCreditCards(userId),
    extraction?.diagnostics?.card_hints,
  );
  const faltan = matched.faltan.map(({ line }) => ({
    line,
    suggested_row: toSuggestedRow(line, chosen, period),
  }));
  const sobran = matched.sobran.map(({ tx }) => ({
    tx: {
      id: tx.id,
      date: tx.date,
      description: tx.description,
      amount_ars: tx.amount_ars,
      origin_currency: tx.origin_currency,
    },
  }));
  const difieren = matched.difieren.map(({ line, tx, delta_ars, delta_usd, score }) => ({
    line,
    tx: {
      id: tx.id,
      date: tx.date,
      description: tx.description,
      amount_ars: tx.amount_ars,
      amount_usd: tx.amount_usd,
    },
    delta_ars,
    delta_usd,
    score,
  }));
  const ya_cargadas_explicadas = matched.ya_cargadas_explicadas.map(({ line, tx, difference_explained }) => ({
    line,
    tx: {
      id: tx.id,
      date: tx.date,
      description: tx.description,
      amount_ars: tx.amount_ars,
      amount_usd: tx.amount_usd,
    },
    difference_explained,
  }));
  return {
    chosen: {
      payment_method_id: chosen.id,
      period,
      card_label: composeLabel(chosen),
    },
    integrity,
    buckets: {
      faltan,
      sobran,
      difieren,
      ya_cargadas_count: matched.ya_cargadas_count,
      ya_cargadas_explicadas,
    },
    questions,
  };
}
export function accessibleCard(paymentMethodId, userId) {
  const pm = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(paymentMethodId);
  if (!pm) return null;
  if (pm.user_id === userId) return pm;
  const coMember = db
    .prepare(
      `SELECT 1 FROM budget_members a JOIN budget_members b ON b.budget_plan_id = a.budget_plan_id
      WHERE a.user_id = ? AND b.user_id = ? LIMIT 1`,
    )
    .get(userId, pm.user_id);
  return coMember ? pm : null;
}
function cardNotFound() {
  const err = new Error('Tarjeta no encontrada');
  err.code = 'card_not_found';
  return err;
}
export function closeReconciliation(input, userId) {
  const { payment_method_id, period, statement_total_ars } = input || {};
  const { year, month } = periodToYearMonth(period);
  const pm = accessibleCard(payment_method_id, userId);
  if (!pm) throw cardNotFound();
  const ownerId = pm.user_id;
  const totalArs = Number(statement_total_ars);
  const totalToStore = Number.isFinite(totalArs) ? totalArs : null;
  return db.transaction(() => {
    const existing = db
      .prepare('SELECT * FROM card_monthly_status WHERE payment_method_id = ? AND year = ? AND month = ?')
      .get(payment_method_id, year, month);
    if (existing && existing.reconciled_at) {
      return {
        ok: true,
        already: true,
        reconciled_at: existing.reconciled_at,
        statement_total_ars: existing.statement_total_ars,
      };
    }
    const now = new Date().toISOString();
    if (existing) {
      db.prepare(
        `UPDATE card_monthly_status
         SET reconciled_at = ?, statement_total_ars = ?, reconciled_by = ?
         WHERE id = ?`,
      ).run(now, totalToStore, userId, existing.id);
    } else {
      db.prepare(
        `INSERT INTO card_monthly_status
           (payment_method_id, owner_id, year, month, reconciled_at, statement_total_ars, reconciled_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(payment_method_id, ownerId, year, month, now, totalToStore, userId);
    }
    return {
      ok: true,
      reconciled_at: now,
      statement_total_ars: totalToStore,
    };
  })();
}
export function getReconciliationStatus(paymentMethodId, period, userId) {
  const { year, month } = periodToYearMonth(period);
  if (!accessibleCard(paymentMethodId, userId)) throw cardNotFound();
  const status = db
    .prepare('SELECT * FROM card_monthly_status WHERE payment_method_id = ? AND year = ? AND month = ?')
    .get(paymentMethodId, year, month);
  const eff = effectiveMonthSql('t');
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(t.amount_ars), 0) AS total
       FROM transactions t
       WHERE t.payment_method_id = @pmId
         AND ${eff} = @period
         AND ${contableSql('t')}
         AND ${readScopeSqlNamed('t')}`,
    )
    .get({
      pmId: paymentMethodId,
      period,
      userId,
    });
  const currentTotal = Math.round(Number(row.total) * 100) / 100;
  return {
    reconciled: !!(status && status.reconciled_at),
    reconciled_at: status ? status.reconciled_at || null : null,
    statement_total_ars: status ? (status.statement_total_ars ?? null) : null,
    current_total_ars: currentTotal,
  };
}
