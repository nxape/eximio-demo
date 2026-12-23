export function addMonths(dateISO, n) {
  if (!dateISO || typeof dateISO !== 'string') throw new Error('addMonths: dateISO inválido');
  const [yStr, mStr, dStr] = dateISO.slice(0, 10).split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  if (!year || !month || !day) throw new Error(`addMonths: fecha inválida "${dateISO}"`);
  const total = year * 12 + (month - 1) + n;
  const targetYear = Math.floor(total / 12);
  const targetMonth = ((total % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDay);
  const mm = String(targetMonth + 1).padStart(2, '0');
  const dd = String(clampedDay).padStart(2, '0');
  return `${targetYear}-${mm}-${dd}`;
}
export function installmentDate(startDateISO, installmentNumber) {
  const n = Number(installmentNumber) || 1;
  return addMonths(startDateISO, n - 1);
}
export function resolveInstallmentDates(tx) {
  const purchaseDate = tx.date;
  const date =
    tx.installment_current && purchaseDate ? installmentDate(purchaseDate, tx.installment_current) : purchaseDate;
  return {
    date,
    start_date: purchaseDate,
  };
}
export function periodOf(dateISO) {
  return dateISO.slice(0, 7);
}
export function effectiveMonthSql(alias = '') {
  const p = alias ? alias + '.' : '';
  return `COALESCE(${p}period, substr(${p}date,1,7))`;
}
export function isCurrentMonthKey(monthKey, now = new Date()) {
  const cur = now.toISOString().slice(0, 7);
  return monthKey === cur;
}
export function windowFloorMonthKey(months, now = new Date()) {
  const n = Math.max(1, Number(months) || 1);
  const cur = now.toISOString().slice(0, 10);
  const anchor = cur.slice(0, 8) + '01';
  return addMonths(anchor, -(n - 1)).slice(0, 7);
}
const MONTHS_ES = {
  ene: 1,
  feb: 2,
  mar: 3,
  abr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  ago: 8,
  sep: 9,
  set: 9,
  oct: 10,
  nov: 11,
  dic: 12,
};
export const YEAR_SUSPICIOUS_MONTHS = 3;
export const DATE_MAX_MONTHS_APART = 15;
export function parseLooseDate(raw, opts = {}) {
  const out = {
    date: null,
    year_inferred: false,
    year_suspicious: false,
    reason: null,
  };
  if (raw == null || raw === '') {
    out.reason = 'vacia';
    return out;
  }
  const s = String(raw).trim();
  let y,
    m,
    d,
    matched = false;
  let mt = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (mt) {
    y = Number(mt[1]);
    m = Number(mt[2]);
    d = Number(mt[3]);
    matched = true;
  }
  if (!matched) {
    mt = s.match(/^(\d{1,2})[-/]([A-Za-zÁÉÍÓÚáéíóú]{3,})[-/](\d{2,4})$/);
    if (mt) {
      const key = mt[2].toLowerCase().slice(0, 3);
      if (MONTHS_ES[key] == null) {
        out.reason = `mes_desconocido:${mt[2]}`;
        return out;
      }
      d = Number(mt[1]);
      m = MONTHS_ES[key];
      y = Number(mt[3]);
      matched = true;
    }
  }
  if (!matched) {
    mt = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
    if (mt) {
      const c1 = Number(mt[1]),
        c2 = Number(mt[2]);
      y = Number(mt[3]);
      if (c1 > 12 && c2 <= 12) {
        d = c1;
        m = c2;
      } else if (c2 > 12 && c1 <= 12) {
        m = c1;
        d = c2;
        out.reason = 'orden_mdy';
      } else {
        d = c1;
        m = c2;
      }
      matched = true;
    }
  }
  if (!matched && opts.period) {
    mt = s.match(/^(\d{1,2})[-/](\d{1,2})$/);
    if (mt) {
      d = Number(mt[1]);
      m = Number(mt[2]);
      y = Number(String(opts.period).slice(0, 4));
      out.year_inferred = true;
      matched = true;
    }
  }
  if (!matched) {
    out.reason = `formato_desconocido:${s}`;
    return out;
  }
  if (y < 100) y += y <= 79 ? 2000 : 1900;
  if (!(m >= 1 && m <= 12)) {
    out.reason = `mes_invalido:${m}`;
    return out;
  }
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (!(d >= 1 && d <= lastDay)) {
    out.reason = `dia_invalido:${d}/${m}`;
    return out;
  }
  if (out.year_inferred && opts.period) {
    const pm = Number(String(opts.period).slice(5, 7));
    if (m > pm + 1) y -= 1;
  }
  if (opts.period) {
    const py = Number(String(opts.period).slice(0, 4));
    const pmo = Number(String(opts.period).slice(5, 7));
    const monthsApart = Math.abs(y * 12 + m - (py * 12 + pmo));
    if (monthsApart > DATE_MAX_MONTHS_APART) {
      out.reason = `fuera_de_rango:${y}-${String(m).padStart(2, '0')}`;
      return out;
    }
    if (monthsApart > YEAR_SUSPICIOUS_MONTHS) out.year_suspicious = true;
  }
  out.date = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return out;
}
