import db from '../db/connection.js';
const EVOLUTION_URL = 'https://api.bluelytics.com.ar/v2/evolution.json';
const FETCH_TIMEOUT_MS = Number(process.env.DOLLAR_PROVIDER_TIMEOUT_MS || 3000);
export const DEFAULT_WINDOW_DAYS = 14;
const MIN_COVERAGE = 0.5;
const MAX_ROWS_FACTOR = 2;
const OUTLIER_RATIO = 0.3;
const iso = (d) => d.toISOString().slice(0, 10);
export function dateDaysAgo(n, now = new Date()) {
  const d = new Date(now.getTime());
  d.setUTCDate(d.getUTCDate() - n);
  return iso(d);
}
export function normalizeEvolution(series, { from, to } = {}) {
  if (!Array.isArray(series)) throw new Error('Shape inválido: se esperaba un array de puntos');
  const rows = [];
  for (const p of series) {
    if (!p || p.source !== 'Blue') continue;
    const date = p.date;
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    if (from && date < from) continue;
    if (to && date > to) continue;
    const buy = Number(p.value_buy);
    const sell = Number(p.value_sell);
    if (!Number.isFinite(buy) || !Number.isFinite(sell)) continue;
    const avg = Number.isFinite(Number(p.value_avg)) ? Number(p.value_avg) : (buy + sell) / 2;
    if (!Number.isFinite(avg) || avg <= 0) continue;
    rows.push({
      date,
      blue_buy: buy,
      blue_sell: sell,
      blue_avg: avg,
    });
  }
  return rows;
}
export function businessDaysBetween(from, to) {
  const out = [];
  for (let d = new Date(from + 'T00:00:00Z'); iso(d) <= to; d.setUTCDate(d.getUTCDate() + 1)) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(iso(d));
  }
  return out;
}
export function missingBusinessDates(from, to) {
  const esperadas = businessDaysBetween(from, to);
  if (!esperadas.length) return [];
  const presentes = new Set(
    db
      .prepare('SELECT date FROM dollar_rates WHERE date BETWEEN ? AND ?')
      .all(from, to)
      .map((r) => r.date),
  );
  return esperadas.filter((d) => !presentes.has(d));
}
async function fetchEvolution() {
  if (typeof globalThis.__RATE_FETCH__ === 'function') return globalThis.__RATE_FETCH__();
  const r = await fetch(EVOLUTION_URL, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`bluelytics evolution.json HTTP ${r.status}`);
  return r.json();
}
function rejectBatch(rows, { from, to, windowDays }) {
  if (!rows.length) return 'lote vacío: el proveedor no devolvió filas en el rango';
  const maxRows = Math.max(windowDays * MAX_ROWS_FACTOR, 1);
  if (rows.length > maxRows) return `lote de ${rows.length} filas excede el techo de ${maxRows}`;
  const esperados = businessDaysBetween(from, to).length;
  if (esperados > 0 && rows.length < Math.floor(esperados * MIN_COVERAGE)) {
    return `cobertura insuficiente: ${rows.length} filas para ${esperados} días hábiles esperados`;
  }
  const avgs = rows.map((r) => r.blue_avg).sort((a, b) => a - b);
  const median = avgs[Math.floor(avgs.length / 2)];
  if (median > 0) {
    const outlier = rows.find((r) => Math.abs(r.blue_avg - median) / median > OUTLIER_RATIO);
    if (outlier) return `outlier ${outlier.blue_avg} el ${outlier.date} contra mediana ${median}`;
  }
  return null;
}
export async function refreshRecentRates({ windowDays = DEFAULT_WINDOW_DAYS, now = new Date() } = {}) {
  const to = dateDaysAgo(1, now);
  const from = dateDaysAgo(windowDays, now);
  const base = {
    written: false,
    inserted: 0,
    updated: 0,
    from,
    to,
  };
  const esperadas = businessDaysBetween(from, to);
  if (!esperadas.length) {
    const reason = `ventana sin días hábiles (${from}..${to}): nada que refrescar`;
    console.warn(`[rates] refresco omitido — ${reason}`);
    return {
      ...base,
      reason,
      missing: [],
    };
  }
  let rows;
  try {
    rows = normalizeEvolution(await fetchEvolution(), {
      from,
      to,
    });
  } catch (e) {
    const reason = `no se pudo obtener/parsear la serie: ${e.message}`;
    console.warn(`[rates] refresco omitido — ${reason}`);
    return {
      ...base,
      reason,
      missing: missingBusinessDates(from, to),
    };
  }
  const rechazo = rejectBatch(rows, {
    from,
    to,
    windowDays,
  });
  if (rechazo) {
    console.warn(`[rates] refresco OMITIDO (no se escribió nada) — ${rechazo}`);
    return {
      ...base,
      reason: rechazo,
      missing: missingBusinessDates(from, to),
    };
  }
  try {
    const upsert = db.prepare(`
      INSERT INTO dollar_rates (date, blue_buy, blue_sell, blue_avg, fetched_at)
      VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      ON CONFLICT(date) DO UPDATE SET
        blue_buy=excluded.blue_buy, blue_sell=excluded.blue_sell,
        blue_avg=excluded.blue_avg, fetched_at=excluded.fetched_at
      WHERE dollar_rates.blue_avg IS NOT excluded.blue_avg
         OR dollar_rates.blue_buy IS NOT excluded.blue_buy
         OR dollar_rates.blue_sell IS NOT excluded.blue_sell
    `);
    const existsStmt = db.prepare('SELECT 1 FROM dollar_rates WHERE date = ?');
    let inserted = 0,
      updated = 0;
    db.transaction((items) => {
      for (const row of items) {
        const existia = existsStmt.get(row.date);
        const info = upsert.run(row.date, row.blue_buy, row.blue_sell, row.blue_avg);
        if (!existia) inserted++;
        else if (info.changes > 0) updated++;
      }
    })(rows);
    const missing = missingBusinessDates(from, to);
    if (inserted || updated) {
      console.log(`[rates] refresco ${from}..${to}: ${inserted} nuevas, ${updated} corregidas`);
    }
    if (missing.length) {
      console.warn(`[rates] ⚠️ quedan ${missing.length} día(s) hábil(es) sin tasa: ${missing.join(', ')}`);
    }
    return {
      written: true,
      inserted,
      updated,
      from,
      to,
      missing,
    };
  } catch (e) {
    console.error(`[rates] ERROR escribiendo el refresco (${from}..${to}): ${e.message}`);
    return {
      ...base,
      reason: `error de escritura: ${e.message}`,
      missing: missingBusinessDates(from, to),
    };
  }
}
export function hasGapsInWindow({ windowDays = DEFAULT_WINDOW_DAYS, now = new Date() } = {}) {
  const to = dateDaysAgo(1, now);
  const from = dateDaysAgo(windowDays, now);
  return missingBusinessDates(from, to).length > 0;
}
