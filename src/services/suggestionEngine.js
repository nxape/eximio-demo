import db from '../db/connection.js';
import { findDuplicateCandidates, pairKey } from './deduplication.js';
import { suggestCategory } from './claude.js';
import { effectiveMonthSql, addMonths } from './dateUtils.js';
import { contableSql } from './contableFilter.js';
import { readScopeSqlNamed } from './readScope.js';
export const SCAN_WINDOW_MONTHS = 3;
export const LLM_BUDGET = 40;
export const MAX_WINDOW_MONTHS = 6;
const GENERIC_CATEGORY_NAMES = new Set(['otros']);
export function buildDedupeKey(type, { transactionId, facet, baseId, relatedId } = {}) {
  if (type === 'reclasificacion') {
    return `recat:${transactionId}:${facet}`;
  }
  if (type === 'duplicado') {
    return `dup:${pairKey(baseId, relatedId)}`;
  }
  throw new Error(`buildDedupeKey: tipo desconocido "${type}"`);
}
export function reclassFacet(payload = {}) {
  const hasCat = !!(payload && payload.category);
  const hasRef = !!(payload && payload.reference);
  if (hasCat && hasRef) return 'cat+ref';
  if (hasCat) return 'cat';
  if (hasRef) return 'ref';
  return null;
}
export function windowBounds(months, now) {
  const m = Math.max(1, Math.floor(Number(months) || 1));
  const toISO = toDateISO(now);
  const to = toISO.slice(0, 7);
  const from = addMonths(`${to}-01`, -(m - 1)).slice(0, 7);
  return {
    from,
    to,
  };
}
function toDateISO(now) {
  if (now instanceof Date) return now.toISOString().slice(0, 10);
  const s = String(now == null ? '' : now);
  if (/^\d{4}-\d{2}$/.test(s)) return `${s}-01`;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return new Date().toISOString().slice(0, 10);
}
export function clampMonths(months) {
  const n = Number(months);
  if (!Number.isFinite(n)) return SCAN_WINDOW_MONTHS;
  return Math.max(1, Math.min(MAX_WINDOW_MONTHS, Math.floor(n)));
}
export function notifySuggestions() {}
export async function scanSuggestions(userId, { months = SCAN_WINDOW_MONTHS, llmBudget = LLM_BUDGET, now } = {}) {
  const winMonths = clampMonths(months);
  const { from, to } = windowBounds(winMonths, now);
  const startedAt = nowIso();
  const runId = db
    .prepare(
      `
    INSERT INTO suggestion_runs (owner_id, window_months, window_from, window_to, started_at)
    VALUES (?, ?, ?, ?, ?)
  `,
    )
    .run(userId, winMonths, from, to, startedAt).lastInsertRowid;
  let scanned = 0;
  let createdReclasificacion = 0;
  let createdDuplicado = 0;
  let llmCalls = 0;
  const budget = Number.isFinite(Number(llmBudget)) ? Math.max(0, Math.floor(Number(llmBudget))) : LLM_BUDGET;
  try {
    const monthSql = effectiveMonthSql('t');
    const rows = db
      .prepare(
        `
      SELECT t.id, t.owner_id, t.visibility, t.date, t.description, t.amount_ars, t.merchant,
             t.reference, t.dedup_hash, t.category_id, t.subcategory_id, t.budget_plan_id,
             t.payment_method_id, t.period, t.is_duplicate, t.duplicate_of
      FROM transactions t
      WHERE ${readScopeSqlNamed('t')}
        AND ${contableSql('t')}
        AND ${monthSql} >= @from
        AND ${monthSql} <= @to
      ORDER BY t.id ASC
    `,
      )
      .all({
        userId,
        from,
        to,
      });
    const excludePairs = loadExcludePairs(userId);
    for (const tx of rows) {
      scanned++;
      const reclassPayload = {};
      if (categoryLooksSuspicious(tx) && llmCalls < budget) {
        llmCalls++;
        let catResult = null;
        try {
          catResult = await suggestCategory(tx.description, tx.merchant, tx.amount_ars);
        } catch (_) {
          catResult = null;
        }
        if (catResult && catResult.category_id && catResult.category_id !== tx.category_id) {
          reclassPayload.category = {
            current_id: tx.category_id,
            current_name: categoryName(tx.category_id),
            suggested_id: catResult.category_id,
            suggested_name: categoryName(catResult.category_id),
            confidence: catResult.confidence || 'low',
            source: 'llm',
            reason: catResult.reason || null,
          };
        }
      }
      const facet = reclassFacet(reclassPayload);
      if (facet) {
        reclassPayload.tx_snapshot = {
          description: tx.description,
          amount_ars: tx.amount_ars,
          date: tx.date,
          period: tx.period || (tx.date ? String(tx.date).slice(0, 7) : null),
        };
        const dedupeKey = buildDedupeKey('reclasificacion', {
          transactionId: tx.id,
          facet,
        });
        if (!isDecided(userId, dedupeKey)) {
          const inserted = insertSuggestion({
            ownerId: userId,
            type: 'reclasificacion',
            transactionId: tx.id,
            relatedTransactionId: null,
            dedupeKey,
            payload: reclassPayload,
            runId,
          });
          if (inserted) createdReclasificacion++;
        }
      }
      const candidates = findDuplicateCandidates(tx, userId, {
        excludePairs,
      });
      for (const { candidate, score } of candidates) {
        const dedupeKey = buildDedupeKey('duplicado', {
          baseId: tx.id,
          relatedId: candidate.id,
        });
        if (excludePairs.has(pairKey(tx.id, candidate.id))) continue;
        if (isDecided(userId, dedupeKey)) {
          excludePairs.add(pairKey(tx.id, candidate.id));
          continue;
        }
        const payload = {
          score: score.score,
          strength: score.strength,
          breakdown: score.breakdown,
          base: {
            id: tx.id,
            description: tx.description,
            amount_ars: tx.amount_ars,
            date: tx.date,
          },
          related: {
            id: candidate.id,
            description: candidate.description,
            amount_ars: candidate.amount_ars,
            date: candidate.date,
          },
        };
        const inserted = insertSuggestion({
          ownerId: userId,
          type: 'duplicado',
          transactionId: tx.id,
          relatedTransactionId: candidate.id,
          dedupeKey,
          payload,
          runId,
        });
        if (inserted) createdDuplicado++;
        excludePairs.add(pairKey(tx.id, candidate.id));
      }
    }
  } finally {
    db.prepare(
      `
      UPDATE suggestion_runs
      SET scanned = ?, created_reclasificacion = ?, created_duplicado = ?, llm_calls = ?, finished_at = ?
      WHERE id = ?
    `,
    ).run(scanned, createdReclasificacion, createdDuplicado, llmCalls, nowIso(), runId);
  }
  const total = createdReclasificacion + createdDuplicado;
  if (total > 0)
    notifySuggestions(userId, {
      run_id: runId,
      created: total,
    });
  return {
    run_id: runId,
    scanned,
    created: {
      reclasificacion: createdReclasificacion,
      duplicado: createdDuplicado,
      total,
    },
    llm_calls: llmCalls,
  };
}
function nowIso() {
  return new Date().toISOString();
}
function categoryLooksSuspicious(tx) {
  if (tx.category_id == null) return true;
  const name = categoryName(tx.category_id);
  if (name && GENERIC_CATEGORY_NAMES.has(name.toLowerCase())) return true;
  const contradiction = db
    .prepare(
      `
    SELECT 1 FROM correction_examples
    WHERE raw_text = ? AND corrected_category_id IS NOT NULL AND corrected_category_id != ?
    LIMIT 1
  `,
    )
    .get(tx.description, tx.category_id);
  return !!contradiction;
}
function categoryName(categoryId) {
  if (categoryId == null) return null;
  const row = db.prepare('SELECT name FROM categories WHERE id = ?').get(categoryId);
  return row ? row.name : null;
}
function isDecided(ownerId, dedupeKey) {
  const row = db
    .prepare(
      `
    SELECT 1 FROM suggestions
    WHERE owner_id = ? AND dedupe_key = ? AND status IN ('aprobada','descartada','aplicada')
    LIMIT 1
  `,
    )
    .get(ownerId, dedupeKey);
  return !!row;
}
function loadExcludePairs(ownerId) {
  const set = new Set();
  const rows = db
    .prepare(
      `
    SELECT transaction_id, related_transaction_id FROM suggestions
    WHERE owner_id = ? AND type = 'duplicado' AND related_transaction_id IS NOT NULL
  `,
    )
    .all(ownerId);
  for (const r of rows) {
    set.add(pairKey(r.transaction_id, r.related_transaction_id));
  }
  return set;
}
function insertSuggestion({ ownerId, type, transactionId, relatedTransactionId, dedupeKey, payload, runId }) {
  const info = db
    .prepare(
      `
    INSERT OR IGNORE INTO suggestions
      (owner_id, type, status, transaction_id, related_transaction_id, dedupe_key, payload, run_id)
    VALUES (?, ?, 'pendiente', ?, ?, ?, ?, ?)
  `,
    )
    .run(ownerId, type, transactionId, relatedTransactionId, dedupeKey, JSON.stringify(payload), runId);
  return info.changes > 0;
}
