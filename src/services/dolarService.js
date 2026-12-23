import db from '../db/connection.js';
const TTL_HOURS = Number(process.env.DOLLAR_RATE_TTL_HOURS || 6);
export const RATE_WINDOW_DAYS = 7;
export function computeAmountUsd(amountArs, rate) {
  if (rate == null) return null;
  const r = Number(rate.blue_avg);
  if (!Number.isFinite(r) || r <= 0) return null;
  const a = Number(amountArs);
  if (!Number.isFinite(a)) return null;
  return +(a / r).toFixed(2);
}
export function computeAmountArs(amountUsd, rate) {
  if (rate == null) return null;
  const r = Number(rate.blue_avg);
  if (!Number.isFinite(r) || r <= 0) return null;
  const u = Number(amountUsd);
  if (!Number.isFinite(u)) return null;
  return +(u * r).toFixed(2);
}
const PROVIDER_TIMEOUT_MS = Number(process.env.DOLLAR_PROVIDER_TIMEOUT_MS || 3000);
let allRatesCache = null;
let allRatesCachedAt = 0;
const ALL_RATES_TTL_MS = 30 * 60 * 1000;
export async function getAllRates() {
  if (allRatesCache && Date.now() - allRatesCachedAt < ALL_RATES_TTL_MS) {
    return allRatesCache;
  }
  try {
    const r = await fetch('https://dolarapi.com/v1/dolares', {
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (r.ok) {
      const data = await r.json();
      allRatesCache = data;
      allRatesCachedAt = Date.now();
      return data;
    }
  } catch (_) {}
  return allRatesCache || [];
}
async function fetchFromAPI() {
  try {
    const r = await fetch('https://api.bluelytics.com.ar/v2/latest', {
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (r.ok) {
      const data = await r.json();
      return {
        blue_buy: data.blue.value_buy,
        blue_sell: data.blue.value_sell,
        blue_avg: data.blue.value_avg,
      };
    }
  } catch (_) {}
  try {
    const r = await fetch('https://dolarapi.com/v1/dolares/blue', {
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (r.ok) {
      const data = await r.json();
      const avg = (data.compra + data.venta) / 2;
      return {
        blue_buy: data.compra,
        blue_sell: data.venta,
        blue_avg: avg,
      };
    }
  } catch (_) {}
  return null;
}
export async function getTodayRate() {
  const today = new Date().toISOString().slice(0, 10);
  const cached = db.prepare('SELECT * FROM dollar_rates WHERE date = ?').get(today);
  if (cached) {
    const ageHours = (Date.now() - new Date(cached.fetched_at).getTime()) / 3600000;
    if (ageHours < TTL_HOURS) return cached;
  }
  const rate = await fetchFromAPI();
  if (!rate) return cached || getClosestRateWithinWindow(today, RATE_WINDOW_DAYS);
  db.prepare(
    `
    INSERT INTO dollar_rates (date, blue_buy, blue_sell, blue_avg, fetched_at)
    VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    ON CONFLICT(date) DO UPDATE SET blue_buy=excluded.blue_buy, blue_sell=excluded.blue_sell,
      blue_avg=excluded.blue_avg, fetched_at=excluded.fetched_at
  `,
  ).run(today, rate.blue_buy, rate.blue_sell, rate.blue_avg);
  return db.prepare('SELECT * FROM dollar_rates WHERE date = ?').get(today);
}
function getClosestRateWithinWindow(date, windowDays) {
  return db
    .prepare(
      `
    SELECT * FROM dollar_rates
    WHERE ABS(julianday(date) - julianday(?)) <= ?
    ORDER BY ABS(julianday(date) - julianday(?))
    LIMIT 1
  `,
    )
    .get(date, windowDays, date);
}
export async function getRateForDate(date) {
  const exact = db.prepare('SELECT * FROM dollar_rates WHERE date = ?').get(date);
  if (exact) return exact;
  const today = new Date().toISOString().slice(0, 10);
  if (date === today) return (await getTodayRate()) ?? null;
  return getClosestRateWithinWindow(date, RATE_WINDOW_DAYS) ?? null;
}
