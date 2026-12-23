import { createHash } from 'node:crypto';
import db from '../db/connection.js';
import { contableSql } from './contableFilter.js';
import { readScopeSqlNamed } from './readScope.js';
export function buildDedupHash(date, amountArs, merchant, installmentCurrent = null) {
  const parts = [date, Math.round(Number(amountArs)), (merchant || '').toLowerCase().trim().replace(/\s+/g, ' ')];
  const cuota = Number(installmentCurrent);
  if (Number.isFinite(cuota) && cuota > 0) parts.push(`c${cuota}`);
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 16);
}
export const W_MONTO = 55;
export const W_DESC = 30;
export const W_REF = 15;
export const UMBRAL_CANDIDATO = 50;
export const UMBRAL_FUERTE = 80;
export const DESC_MIN_SECUNDARIA = 0.4;
export const VENTANA_DIAS = 3;
export const AMOUNT_TOLERANCE = 0.01;
const GATEWAY_PREFIXES = ['dlocal', 'paypal'];
const MIN_TOKEN_LEN = 3;
export function normalizeText(s) {
  let out = String(s == null ? '' : s).toLowerCase();
  const starIdx = out.indexOf('*');
  if (starIdx !== -1) {
    const head = out.slice(0, starIdx).replace(/[^a-z0-9]/g, '');
    if (GATEWAY_PREFIXES.includes(head)) {
      out = out.slice(starIdx + 1);
    }
  }
  return out
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function trigramsOf(s) {
  const set = new Set();
  for (let i = 0; i + 3 <= s.length; i++) {
    set.add(s.slice(i, i + 3));
  }
  return set;
}
export function trigramJaccard(a, b) {
  const sa = String(a == null ? '' : a);
  const sb = String(b == null ? '' : b);
  if (sa.length < MIN_TOKEN_LEN || sb.length < MIN_TOKEN_LEN) {
    if (sa.length === 0 && sb.length === 0) return 0;
    return sa === sb ? 1 : 0;
  }
  const ta = trigramsOf(sa);
  const tb = trigramsOf(sb);
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  const union = ta.size + tb.size - inter;
  return union === 0 ? 0 : inter / union;
}
export function tokenContainment(a, b) {
  const ta = String(a == null ? '' : a)
    .split(' ')
    .filter((t) => t.length >= MIN_TOKEN_LEN);
  const tb = String(b == null ? '' : b)
    .split(' ')
    .filter((t) => t.length >= MIN_TOKEN_LEN);
  if (ta.length === 0 || tb.length === 0) return 0;
  const contained = (token, list) => list.some((u) => u.includes(token) || token.includes(u));
  let hits = 0;
  for (const t of ta) if (contained(t, tb)) hits++;
  for (const u of tb) if (contained(u, ta)) hits++;
  return hits / (ta.length + tb.length);
}
function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}
function dateMs(d) {
  if (d == null) return NaN;
  const t = new Date(d).getTime();
  return Number.isFinite(t) ? t : NaN;
}
const MS_PER_DAY = 24 * 60 * 60 * 1000;
export function scoreDuplicate(a = {}, b = {}) {
  const ta = dateMs(a.date);
  const tb = dateMs(b.date);
  const dateDiffDays = Number.isNaN(ta) || Number.isNaN(tb) ? Infinity : Math.abs(ta - tb) / MS_PER_DAY;
  const withinWindow = dateDiffDays <= VENTANA_DIAS;
  const na = normalizeText(a.description);
  const nb = normalizeText(b.description);
  const descSim = Math.max(trigramJaccard(na, nb), tokenContainment(na, nb));
  if (!withinWindow) {
    return {
      score: 0,
      isCandidate: false,
      strength: null,
      reason: 'fuera_de_ventana',
      breakdown: {
        amount: 0,
        description: 0,
        reference: 0,
        amountEqual: false,
        descSim,
        refMatch: false,
        dateDiffDays,
        withinWindow: false,
      },
    };
  }
  const ra = Math.round(Number(a.amount_ars));
  const rb = Math.round(Number(b.amount_ars));
  const amountsFinite = Number.isFinite(ra) && Number.isFinite(rb);
  const maxAbs = Math.max(Math.abs(ra), Math.abs(rb));
  const reldiff = !amountsFinite ? 1 : maxAbs === 0 ? 0 : Math.abs(ra - rb) / maxAbs;
  const amountSim = 1 - Math.min(reldiff / AMOUNT_TOLERANCE, 1);
  const amountEqual = amountsFinite && ra === rb;
  const amountWithinTolerance = amountsFinite && reldiff <= AMOUNT_TOLERANCE;
  const refA = a.reference == null ? '' : normalizeText(a.reference);
  const refB = b.reference == null ? '' : normalizeText(b.reference);
  const refMatch = refA.length > 0 && refB.length > 0 && refA === refB;
  const amountPts = Math.round(amountSim * W_MONTO);
  const descPts = Math.round(descSim * W_DESC);
  const refPts = refMatch ? W_REF : 0;
  const score = clamp(amountPts + descPts + refPts, 0, 100);
  const hasSecondary = descSim >= DESC_MIN_SECUNDARIA || refMatch;
  const isCandidate = withinWindow && amountWithinTolerance && score >= UMBRAL_CANDIDATO && hasSecondary;
  let reason;
  if (!isCandidate) {
    if (!amountWithinTolerance) reason = 'monto_distinto';
    else if (score < UMBRAL_CANDIDATO) reason = 'bajo_umbral';
    else reason = 'monto_solo';
  }
  const strength = !isCandidate ? null : score >= UMBRAL_FUERTE ? 'strong' : 'weak';
  return {
    score,
    isCandidate,
    strength,
    ...(reason
      ? {
          reason,
        }
      : {}),
    breakdown: {
      amount: amountPts,
      description: descPts,
      reference: refPts,
      amountEqual,
      reldiff,
      amountSim,
      descSim,
      refMatch,
      dateDiffDays,
      withinWindow,
    },
  };
}
export function pairKey(idA, idB) {
  const x = Number(idA);
  const y = Number(idB);
  return x <= y ? `${x}|${y}` : `${y}|${x}`;
}
export function findDuplicateCandidates(tx = {}, userId, opts = {}) {
  const { includeNonCandidates = false, excludePairs = null } = opts;
  if (userId == null) return [];
  const txDate = tx.date == null ? null : String(tx.date);
  if (!txDate || Number.isNaN(dateMs(txDate))) return [];
  const rows = db
    .prepare(
      `
    SELECT id, owner_id, visibility, date, description, amount_ars, merchant, reference,
           dedup_hash, is_duplicate, duplicate_of, category_id, subcategory_id,
           budget_plan_id, payment_method_id, period, notes
    FROM transactions
    WHERE ${readScopeSqlNamed()}
      AND ${contableSql()}
      AND id != @selfId
      AND ABS(julianday(date) - julianday(@txDate)) <= @ventana
      AND (dedup_hash IS NULL OR @txHash IS NULL OR dedup_hash != @txHash)
  `,
    )
    .all({
      userId,
      selfId: tx.id == null ? -1 : tx.id,
      txDate,
      ventana: VENTANA_DIAS,
      txHash: tx.dedup_hash == null ? null : String(tx.dedup_hash),
    });
  const out = [];
  for (const candidate of rows) {
    if (excludePairs && tx.id != null && excludePairs.has(pairKey(tx.id, candidate.id))) continue;
    const score = scoreDuplicate(tx, candidate);
    if (!includeNonCandidates && !score.isCandidate) continue;
    out.push({
      candidate,
      score,
    });
  }
  out.sort((x, y) => y.score.score - x.score.score);
  return out;
}
