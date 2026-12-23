import {
  scoreDuplicate,
  normalizeText,
  tokenContainment,
  trigramJaccard,
  DESC_MIN_SECUNDARIA,
} from '../deduplication.js';
export const RECON_DATE_WINDOW_DAYS = 5;
export const RECON_AMOUNT_TOLERANCE_PCT = 0.01;
export const RECON_AMOUNT_TOLERANCE_FLOOR_ARS = 5;
export const RECON_DESC_MIN = DESC_MIN_SECUNDARIA;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
export function amountTolerance(amountArs) {
  const a = Math.abs(Number(amountArs));
  const pct = Number.isFinite(a) ? a * RECON_AMOUNT_TOLERANCE_PCT : 0;
  return Math.max(pct, RECON_AMOUNT_TOLERANCE_FLOOR_ARS);
}
function dateMs(d) {
  if (d == null) return null;
  const t = new Date(d).getTime();
  return Number.isFinite(t) ? t : null;
}
function monthDay(d) {
  const s = String(d == null ? '' : d);
  const m = s.match(/^\d{4}-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}` : null;
}
function descSimilarity(a, b) {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  return Math.max(trigramJaccard(na, nb), tokenContainment(na, nb));
}
export function datesMatch(a, b) {
  const ta = dateMs(a);
  const tb = dateMs(b);
  if (ta != null && tb != null) {
    const diffDays = Math.abs(ta - tb) / MS_PER_DAY;
    if (diffDays <= RECON_DATE_WINDOW_DAYS) return true;
    const yA = String(a).slice(0, 4);
    const yB = String(b).slice(0, 4);
    if (yA === yB) return false;
  }
  const mdA = monthDay(a);
  const mdB = monthDay(b);
  return !!(mdA && mdB && mdA === mdB);
}
function isUsd(x) {
  return String(x?.origin_currency || '').toUpperCase() === 'USD';
}
function r(n) {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? v : NaN;
}
export function evaluatePair(line, tx) {
  const descSim = descSimilarity(line.description, tx.description);
  const isStrongDesc = descSim >= RECON_DESC_MIN;
  const datesOk = datesMatch(line.date, tx.date);
  const lineCuota = line.installment_current != null && line.installment_total != null;
  const txCuota = tx.numero_cuota_documento != null;
  let installmentOk = true;
  if (lineCuota && txCuota) {
    installmentOk = Number(line.installment_current) === Number(tx.numero_cuota_documento);
  }
  const kind = isUsd(line) || isUsd(tx) ? 'usd' : 'ars';
  let deltaArs = null;
  let deltaUsd = null;
  let amountWithinTolerance = false;
  let differenceExplained = null;
  if (kind === 'usd') {
    const luC = Math.round(Number(line.amount_usd) * 100);
    const tuC = Math.round(Number(tx.amount_usd) * 100);
    deltaUsd = Number.isFinite(luC) && Number.isFinite(tuC) ? Math.abs(luC - tuC) / 100 : null;
    const usdTol = Math.max(Math.abs(Number(line.amount_usd) || 0) * RECON_AMOUNT_TOLERANCE_PCT, 0.05);
    amountWithinTolerance = deltaUsd != null && deltaUsd <= usdTol;
    if (line.amount_ars != null && tx.amount_ars != null) {
      deltaArs = Math.abs(r(line.amount_ars) - r(tx.amount_ars));
      if (amountWithinTolerance && deltaArs > amountTolerance(tx.amount_ars)) {
        differenceExplained = 'usd_no_pesificado';
      }
    }
  } else {
    const la = r(line.amount_ars);
    const ta = r(tx.amount_ars);
    deltaArs = Number.isFinite(la) && Number.isFinite(ta) ? Math.abs(la - ta) : null;
    const tol = amountTolerance(Math.max(Math.abs(la) || 0, Math.abs(ta) || 0));
    amountWithinTolerance = deltaArs != null && deltaArs <= tol;
  }
  const sd = scoreDuplicate(
    {
      date: line.date,
      amount_ars: line.amount_ars,
      description: line.description,
      reference: line.reference,
    },
    {
      date: tx.date,
      amount_ars: tx.amount_ars,
      description: tx.description,
      reference: tx.reference,
    },
  );
  return {
    descSim,
    datesOk,
    installmentOk,
    kind,
    deltaArs,
    deltaUsd,
    amountWithinTolerance,
    isStrongDesc,
    score: sd.score,
    differenceExplained,
  };
}
export function matchStatement(statementLines = [], existingTx = [], opts = {}) {
  const lines = Array.isArray(statementLines) ? statementLines : [];
  const txs = Array.isArray(existingTx) ? existingTx : [];
  const usedTx = new Set();
  const faltan = [];
  const difieren = [];
  const ya_cargadas = [];
  const ya_cargadas_explicadas = [];
  for (const line of lines) {
    let best = null;
    for (const tx of txs) {
      if (tx.id != null && usedTx.has(tx.id)) continue;
      const ev = evaluatePair(line, tx);
      if (!ev.isStrongDesc || !ev.datesOk || !ev.installmentOk) continue;
      if (
        best == null ||
        (ev.amountWithinTolerance && !best.ev.amountWithinTolerance) ||
        (ev.amountWithinTolerance === best.ev.amountWithinTolerance && ev.descSim > best.ev.descSim)
      ) {
        best = {
          tx,
          ev,
        };
      }
    }
    if (!best) {
      faltan.push({
        line,
      });
      continue;
    }
    if (best.tx.id != null) usedTx.add(best.tx.id);
    if (best.ev.amountWithinTolerance) {
      const explained = best.ev.differenceExplained;
      const entry = {
        line,
        tx: best.tx,
        score: best.ev.score,
        difference_explained: explained,
      };
      ya_cargadas.push(entry);
      if (explained)
        ya_cargadas_explicadas.push({
          line,
          tx: best.tx,
          difference_explained: explained,
        });
    } else {
      difieren.push({
        line,
        tx: best.tx,
        delta_ars: best.ev.deltaArs,
        delta_usd: best.ev.deltaUsd,
        score: best.ev.score,
      });
    }
  }
  const sobran = txs
    .filter((tx) => tx.id == null || !usedTx.has(tx.id))
    .map((tx) => ({
      tx,
    }));
  void opts;
  return {
    faltan,
    sobran,
    difieren,
    ya_cargadas,
    ya_cargadas_count: ya_cargadas.length,
    ya_cargadas_explicadas,
  };
}
