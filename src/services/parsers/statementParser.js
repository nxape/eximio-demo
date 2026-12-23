import { parseLooseDate } from '../dateUtils.js';
const AR_AMOUNT = String.raw`-?\d{1,3}(?:\.\d{3})*,\d{2}`;
export function parseAmount(raw) {
  if (raw == null) return NaN;
  const s = String(raw).replace(/[$\s]/g, '').replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}
export function detectInstallment(text) {
  if (!text)
    return {
      current: null,
      total: null,
    };
  const m = String(text).match(/(?:^|\s|\b)(?:CTA\.?\s*)?(\d{1,2})\s*(?:\/|\s+de\s+)\s*(\d{1,2})(?:\s|$)/i);
  if (!m)
    return {
      current: null,
      total: null,
    };
  const current = Number(m[1]),
    total = Number(m[2]);
  if (total < 2 || current < 1 || current > total)
    return {
      current: null,
      total: null,
    };
  return {
    current,
    total,
  };
}
export function cleanDescription(raw) {
  return String(raw || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[\s$:.\-]+$/, '')
    .trim();
}
const CHARGE_HINTS = [
  /\bseguro\b/i,
  /\bcomis(?:i[óo]n|iones)?\b/i,
  /\bi\.?v\.?a\.?\b/i,
  /\bpercep/i,
  /\bimpuesto/i,
  /\bsellado\b/i,
  /\bmantenimiento\b/i,
  /\brenovaci[óo]n\b/i,
  /\bintereses?\b/i,
  /\biibb\b/i,
  /\bingresos\s+brutos\b/i,
  /\bderecho\s+de\s+emisi[óo]n\b/i,
  /\bgastos?\s+de\s+servicio\b/i,
  /\bcargo\b/i,
  /\badminist/i,
  /\bdb\.?\s*(?:iva|rg)\b/i,
  /\brg\s*\d{4}\b/i,
  /\bdigital\b/i,
];
const PAYMENT_HINTS = [
  /\bsu\s+pago\b/i,
  /\bpago\s+(?:de\s+)?(?:tu|su|del)\s+(?:tarjeta|plan|resumen)/i,
  /\bpago\s+recibido\b/i,
  /\bsaldo\s+anterior\b/i,
  /\btotal\s+mes\s+anterior\b/i,
  /\bpago\s+del\s+plan\b/i,
];
const REFUND_HINTS = [
  /\bdevoluci[óo]n\b/i,
  /\bnota\s+de\s+cr[ée]dito\b/i,
  /\breintegro\b/i,
  /\bdev\.?\s*imp/i,
  /\bajuste\b/i,
];
export function classifyLineType(description, amount, installment) {
  const d = description || '';
  if (PAYMENT_HINTS.some((re) => re.test(d))) return 'pago';
  if (REFUND_HINTS.some((re) => re.test(d))) return 'ajuste';
  if (CHARGE_HINTS.some((re) => re.test(d))) return 'cargo';
  if (installment && installment.total > 1) return 'cuota';
  if (amount < 0) return 'ajuste';
  return 'consumo';
}
const HOLDER_TOTAL = new RegExp(
  String.raw`(?:TOTAL\s+(?:TITULAR|ADICIONAL)\s+|TARJETA\s+(\d{4})\s+Total\s+Consumos\s+de\s+)([A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ\s.]{3,}?)\s*\$?\s*(` +
    AR_AMOUNT +
    String.raw`)` +
    String.raw`\s*(?:U\$[SD]\s*)?(\d{1,3}(?:\.\d{3})*,\d{2})?`,
  'i',
);
const HOLDER_SUBTOTAL = /Tarjeta\s+(\d{4})\s+(.+?)\s*Subtotal:/i;
const SUBTOTAL_LABELS = [
  {
    key: 'total_a_pagar',
    re: /\b(?:total\s+a\s+pagar|saldo\s+en\s+pesos|balance\s+total\s+pesos)/i,
  },
  {
    key: 'saldo_anterior',
    re: /\bsaldo\s+anterior/i,
  },
  {
    key: 'total_consumos',
    re: /\btotal\s+consumos/i,
  },
  {
    key: 'consumos',
    re: /^\s*(?:compras|consumos|gastos\s+en\s+pesos)/i,
  },
  {
    key: 'cargos',
    re: /\btotal\s+cargos|\bcargos\s+y\s+comisiones/i,
  },
  {
    key: 'impuestos',
    re: /\btotal\s+impuestos/i,
  },
  {
    key: 'intereses',
    re: /^\s*intereses\s*$/i,
  },
];
const AMOUNT_AT_END = new RegExp(
  String.raw`(` +
    AR_AMOUNT +
    String.raw`)` +
    String.raw`(?:\s*U\$[SD]?\s*[\d.,]+)?` +
    String.raw`(?:\s*\d{1,3}(?:\.\d{3})*,\d{2})?` +
    String.raw`\s*$`,
);
export function extractDeclaredSubtotals(lines) {
  const found = {};
  const hits = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    for (const { key, re } of SUBTOTAL_LABELS) {
      if (!re.test(line)) continue;
      const m = line.match(AMOUNT_AT_END);
      if (!m) continue;
      const val = parseAmount(m[1]);
      if (!Number.isFinite(val)) continue;
      hits.push({
        key,
        value: val,
        line,
      });
      found[key] = val;
      break;
    }
  }
  const base = found.total_consumos ?? found.consumos;
  if (base != null) {
    found.total_periodo =
      Math.round((base + (found.cargos ?? 0) + (found.impuestos ?? 0) + (found.intereses ?? 0)) * 100) / 100;
  }
  return {
    subtotals: found,
    hits,
  };
}
const AMOUNT_BOUNDED = String.raw`(?<=[^\d]|^)(-?\d{1,3}(?:\.\d{3})*,\d{2})`;
const TX_PATTERNS = [
  {
    id: 'comprobante-fecha-desc-monto',
    re: new RegExp(String.raw`^(\d{5})(\d{2}/\d{2}/\d{4})(.+?)` + AMOUNT_BOUNDED + String.raw`(?:(\d{2}/\d{2}))?\s*$`),
    map: (m) => ({
      ref: m[1],
      dateRaw: m[2],
      desc: m[3],
      amount: m[4],
      cuota: m[5],
    }),
  },
  {
    id: 'fecha-desc-usd',
    re: new RegExp(String.raw`^(\d{2}-\d{2}-\d{2})\s+(.+?)USD\s+(\d{1,3}(?:\.\d{3})*,\d{2})\s+\d+,\d{2}\s*$`),
    map: (m) => ({
      dateRaw: m[1],
      desc: m[2],
      amountUsd: m[3],
      currency: 'USD',
    }),
  },
  {
    id: 'fecha-desc-comprobante-monto',
    re: new RegExp(
      String.raw`^(\d{2}-\d{2}-\d{2})\s*([*K]?)(.+?)(?:\s(\d{2}/\d{2}))?\s*(\d{6})(` + AR_AMOUNT + String.raw`)\s*$`,
    ),
    map: (m) => ({
      dateRaw: m[1],
      desc: m[3],
      cuota: m[4],
      ref: m[5],
      amount: m[6],
    }),
  },
  {
    id: 'fecha-desc-monto',
    re: new RegExp(String.raw`^(\d{2}-\d{2}-\d{2})\s+(.+?)\s+(` + AR_AMOUNT + String.raw`)\s*$`),
    map: (m) => ({
      dateRaw: m[1],
      desc: m[2],
      amount: m[3],
    }),
  },
  {
    id: 'iso-ref-desc-usd',
    re: /^(\d{4}-\d{2}-\d{2})(\d{10})(.+?)U\$S\s*(\d{1,3}(?:\.\d{3})*,\d{2})\s*$/,
    map: (m) => ({
      dateRaw: m[1],
      ref: m[2],
      desc: m[3],
      amountUsd: m[4],
      currency: 'USD',
    }),
  },
  {
    id: 'iso-ref-desc-ars',
    re: new RegExp(String.raw`^(\d{4}-\d{2}-\d{2})(\d{10})(.+?)(-)?\s*\$\s*(` + AR_AMOUNT + String.raw`)\s*$`),
    map: (m) => ({
      dateRaw: m[1],
      ref: m[2],
      desc: m[3],
      amount: (m[4] || '') + m[5],
    }),
  },
  {
    id: 'fecha-desc-monto-simple',
    re: new RegExp(String.raw`^(\d{2}/\d{2}/\d{4})\s*(.+?)\s*(-?` + AR_AMOUNT + String.raw`)\s*$`),
    map: (m) => ({
      dateRaw: m[1],
      desc: m[2],
      amount: m[3],
    }),
  },
  {
    id: 'fecha-desc-monto-negativo-pegado',
    re: new RegExp(String.raw`^(\d{2}[-/]\d{2}[-/]\d{2,4})\s+(.+?)(-\d{1,3}(?:\.\d{3})*,\d{2})\s*$`),
    map: (m) => ({
      dateRaw: m[1],
      desc: m[2],
      amount: m[3],
    }),
  },
];
const SKIP_LINE = [
  /^\s*$/,
  /^\d+$/,
  /^[›»\s]+$/,
  /^(?:FECHA|Fecha)(?:REFERENCIA|#Ref)/i,
  /^DETALLE\b/i,
  /^CONSUMOS\s*$/i,
  /^MES\s+ANTERIOR/i,
  /^TOTAL\b/i,
  /^SUBTOTAL/i,
  /^Total\b/i,
  /\bTOTAL\s+(?:CONSUMOS|CARGOS|IMPUESTOS|A\s+PAGAR|MES)/i,
  /^(?:CARGOS|IMPUESTOS|INTERESES|TASAS|Comisiones|Impuestos|Intereses|Pagos|Movimientos)\s*$/i,
  /^(?:TNA|TEA|TEM|CFT|TDP|TNP)\b/i,
  /^\s*P[áa]gina\s*\d+/i,
  /^FIN DEL DETALLE/i,
  /^CUOTAS A VENCER/i,
  /^PUNTOS PARA/i,
  /^M[ÁA]S INFORMACI[ÓO]N/i,
  /^Legales/i,
  /\bcuotas de\s*\$/i,
  /^Plan\s+V:/i,
  /^L[íi]mite/i,
  /^Balance total/i,
  /^Saldo\b/i,
  /^Pago\s+(?:m[íi]nimo|en|del)/i,
  /^M[ée]todo de pago/i,
  /^Ciclo de facturaci[óo]n/i,
  /^(?:Cierre|Vencimiento|Pr[óo]ximo)\b/i,
  /^¿/,
  /^Aclaraci[óo]n/,
  /^Ver mi disponible/i,
  /^Si (?:hiciste|desea|Usted)/i,
  /^Podés/i,
  /^Aboná/i,
  /^Hola/i,
  /^Este es el resumen/i,
  /^(?:Gastos|Comisiones|Impuestos|Intereses|Pagos)\s+(?:en|total)/i,
  /^\d{2}-\w{3}-\d{2}/,
  /^U\$[SD]?\s*[\d.,]+$/,
  /^\$\s*[\d.,-]+$/,
  /^\s*[\d.,]+\s*$/,
  /^\s*\d+[.,]\d+%\s*$/,
];
export function isSkippable(line) {
  return SKIP_LINE.some((re) => re.test(line));
}
function looksLikeCandidate(line) {
  if (isSkippable(line)) return false;
  const hasDate = /\d{2}[-/]\d{2}[-/]\d{2,4}|\d{4}-\d{2}-\d{2}/.test(line);
  const hasAmount = new RegExp(AR_AMOUNT).test(line);
  return hasDate && hasAmount;
}
function joinWrappedRows(lines) {
  const ANY_DATE = /^\d{2}[-/]\d{2}[-/]\d{2,4}|^\d{4}-\d{2}-\d{2}/;
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const cur = lines[i].trimEnd();
    const startsWithDate = ANY_DATE.test(cur.trim());
    const hasAmount = new RegExp(AR_AMOUNT + String.raw`\s*$`).test(cur);
    if (startsWithDate && !hasAmount) {
      let joined = cur.trim();
      let consumed = 0;
      let gotAmount = false;
      for (let k = 1; k <= 3 && i + k < lines.length; k++) {
        const nxt = lines[i + k].trim();
        if (!nxt || ANY_DATE.test(nxt)) break;
        const isRef = /^\d{5,6}$/.test(nxt);
        const isAmount = new RegExp(`^-?${AR_AMOUNT}$`).test(nxt);
        const dateOnly = /^\d{2}[-/]\d{2}[-/]\d{2,4}$|^\d{4}-\d{2}-\d{2}$/.test(cur.trim());
        const isDescPiece =
          dateOnly &&
          !isRef &&
          !isAmount &&
          nxt.length <= 40 &&
          !new RegExp(AR_AMOUNT).test(nxt) &&
          /^[A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ\s.*]*$/.test(nxt);
        if (isRef || isAmount) {
          joined += nxt;
          consumed = k;
          if (isAmount) {
            gotAmount = true;
            break;
          }
        } else if (isDescPiece && !gotAmount) {
          joined += ' ' + nxt;
          consumed = k;
        } else break;
      }
      out.push(joined);
      i += consumed;
    } else {
      out.push(cur);
    }
  }
  return out;
}
export function detectCardHints(text) {
  const t = String(text || '');
  const last4 = new Set();
  const patterns = [
    /finalizada\s*en\s*(\d{4})/gi,
    /\bTARJETA\s+(\d{4})\b/gi,
    /\bTarjeta\s+(\d{4})\b/g,
    /(?:terminada|termina)\s*en\s*(\d{4})/gi,
    /[·*x]{3,}\s*(\d{4})/gi,
  ];
  for (const re of patterns) {
    for (const m of t.matchAll(re)) if (m[1]) last4.add(m[1]);
  }
  const issuer = null;
  return {
    last4: [...last4],
    issuer,
  };
}
export function parseStatementText(text, opts = {}) {
  const period = opts.period;
  const rawLines = String(text).split('\n');
  const lines = joinWrappedRows(rawLines);
  const { subtotals, hits } = extractDeclaredSubtotals(lines);
  const cardHints = detectCardHints(text);
  const parsed = [];
  const unparsed = [];
  const byHolder = {};
  const byHolderUsd = {};
  let candidates = 0;
  let blockStart = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const htm = line.match(HOLDER_TOTAL);
    const ht = htm || line.match(HOLDER_SUBTOTAL);
    if (ht) {
      const holder = ht[2].trim().replace(/\s+/g, ' ');
      const last4 = ht[1] && /^\d{4}$/.test(ht[1]) ? ht[1] : null;
      for (let k = blockStart; k < parsed.length; k++) {
        if (parsed[k].holder_name == null) {
          parsed[k].holder_name = holder;
          parsed[k].holder_last4 = last4;
        }
      }
      if (htm && htm[3]) {
        byHolder[holder] = parseAmount(htm[3]);
        const usd = htm[4] ? parseAmount(htm[4]) : 0;
        if (Number.isFinite(usd)) byHolderUsd[holder] = usd;
      }
      blockStart = parsed.length;
      continue;
    }
    if (!/\d{2}[-/]\d{2}[-/]\d{2,4}|\d{4}-\d{2}-\d{2}/.test(line)) {
      const cm = line.match(new RegExp(String.raw`^([A-ZÁÉÍÓÚÑa-z].*?)\s*` + AMOUNT_BOUNDED + String.raw`\s*$`));
      const esTotal = /^\s*(?:total|subtotal|fin del detalle)\b/i.test(line);
      if (!esTotal && cm && CHARGE_HINTS.some((re) => re.test(cm[1]))) {
        const amt = parseAmount(cm[2]);
        if (Number.isFinite(amt)) {
          candidates++;
          parsed.push({
            date: opts.closingDate || (period ? `${period}-28` : null),
            description: cleanDescription(cm[1]),
            amount_ars: amt,
            amount_usd: null,
            origin_currency: 'ARS',
            line_type: 'cargo',
            installment_current: null,
            installment_total: null,
            holder_name: null,
            holder_last4: null,
            reference: null,
            raw_text: line,
            year_suspicious: false,
            date_imputed: true,
            _pattern: 'cargo-sin-fecha',
          });
        }
      }
      continue;
    }
    if (isSkippable(line)) continue;
    const isCandidate = looksLikeCandidate(line);
    if (isCandidate) candidates++;
    let matched = null;
    for (const p of TX_PATTERNS) {
      const m = line.match(p.re);
      if (m) {
        matched = {
          ...p.map(m),
          _pattern: p.id,
        };
        break;
      }
    }
    if (!matched) {
      if (isCandidate)
        unparsed.push({
          line: i + 1,
          text: line,
          reason: 'ningun_patron',
        });
      continue;
    }
    const dt = parseLooseDate(matched.dateRaw, {
      period,
    });
    if (!dt.date) {
      unparsed.push({
        line: i + 1,
        text: line,
        reason: `fecha:${dt.reason}`,
      });
      continue;
    }
    const desc = cleanDescription(matched.desc);
    const cuota = matched.cuota ? detectInstallment(matched.cuota) : detectInstallment(desc);
    const isUsd = matched.currency === 'USD';
    const amountUsd = isUsd ? parseAmount(matched.amountUsd) : null;
    const amountArs = matched.amount != null ? parseAmount(matched.amount) : null;
    if (isUsd && !Number.isFinite(amountUsd)) {
      unparsed.push({
        line: i + 1,
        text: line,
        reason: 'usd_sin_monto',
      });
      continue;
    }
    if (!isUsd && !Number.isFinite(amountArs)) {
      unparsed.push({
        line: i + 1,
        text: line,
        reason: 'monto_ilegible',
      });
      continue;
    }
    const amountForType = isUsd ? amountUsd : amountArs;
    const line_type = classifyLineType(desc, amountForType, cuota);
    parsed.push({
      date: dt.date,
      description: desc,
      amount_ars: isUsd ? null : amountArs,
      amount_usd: amountUsd,
      origin_currency: isUsd ? 'USD' : 'ARS',
      line_type,
      installment_current: cuota.current,
      installment_total: cuota.total,
      holder_name: null,
      holder_last4: null,
      reference: matched.ref || null,
      raw_text: line,
      year_suspicious: dt.year_suspicious || false,
      _pattern: matched._pattern,
      line: i + 1,
    });
  }
  const confidence = candidates > 0 ? parsed.length / candidates : 0;
  return {
    statement_lines: parsed,
    declared_subtotals: {
      ...subtotals,
      by_holder: byHolder,
      by_holder_usd: byHolderUsd,
    },
    diagnostics: {
      confidence: Math.round(confidence * 1000) / 1000,
      candidate_lines: candidates,
      parsed_lines: parsed.length,
      unparsed,
      subtotal_hits: hits,
      chars: String(text).length,
      truncated_by_llm_limit: String(text).length > 12000,
      card_hints: cardHints,
    },
  };
}
function amountSplitAlternatives(line) {
  const alts = [];
  const m = String(line.raw_text || '').match(/^(.*?)(\d{1,3}(?:\.\d{3})*,\d{2})\s*(?:\d{2}\/\d{2})?\s*$/);
  if (!m) return alts;
  const head = m[1];
  const digits = m[2].replace(/\./g, '').replace(',', '.');
  const intPart = digits.split('.')[0];
  for (let cut = 1; cut <= 2 && cut < intPart.length; cut++) {
    const rest = Number(intPart.slice(cut) + '.' + digits.split('.')[1]);
    if (!Number.isFinite(rest) || rest <= 0) continue;
    alts.push({
      amount_ars: Math.round(rest * 100) / 100,
      moved: intPart.slice(0, cut),
    });
  }
  return alts;
}
export function reconcileAmbiguousSplit(statementLines, declared, opts = {}) {
  const corrections = [];
  const tolerance = opts.tolerance ?? INTEGRITY_TOLERANCE;
  const groups = new Map();
  for (const l of statementLines) {
    if (l.line_type === 'pago') continue;
    const key = l.holder_name || '__sin_titular__';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(l);
  }
  const targets = [];
  for (const [holder, lines] of groups) {
    const declaredForHolder = declared?.by_holder?.[holder];
    if (declaredForHolder != null)
      targets.push({
        lines,
        expected: declaredForHolder,
        scope: holder,
      });
  }
  if (!targets.length && declared?.total_consumos != null) {
    targets.push({
      lines: statementLines.filter((l) => l.line_type !== 'pago' && !['cargo'].includes(l.line_type)),
      expected: declared.total_consumos,
      scope: 'total_consumos',
    });
  }
  for (const { lines, expected, scope } of targets) {
    const sum = () => Math.round(lines.reduce((a, l) => a + (Number(l.amount_ars) || 0), 0) * 100) / 100;
    if (Math.abs(sum() - expected) <= Math.abs(expected) * tolerance) continue;
    let done = false;
    for (const line of lines) {
      if (done || line.origin_currency === 'USD') continue;
      for (const alt of amountSplitAlternatives(line)) {
        const before = line.amount_ars;
        line.amount_ars = alt.amount_ars;
        if (Math.abs(sum() - expected) <= Math.abs(expected) * tolerance) {
          line.description = line.description + alt.moved;
          line.split_corrected = {
            from: before,
            to: alt.amount_ars,
            moved_digits: alt.moved,
            scope,
          };
          corrections.push({
            description: line.description,
            from: before,
            to: alt.amount_ars,
            scope,
          });
          done = true;
          break;
        }
        line.amount_ars = before;
      }
    }
  }
  return {
    fixed: corrections.length,
    corrections,
  };
}
export const INTEGRITY_TOLERANCE = 0.01;
export function checkIntegrity(statementLines, declared, opts = {}) {
  const tolerance = opts.tolerance ?? INTEGRITY_TOLERANCE;
  const detail = statementLines.filter((l) => l.line_type !== 'pago');
  const extracted = Math.round(detail.reduce((a, l) => a + (Number(l.amount_ars) || 0), 0) * 100) / 100;
  const byHolder = declared?.by_holder || {};
  const holderKeys = Object.keys(byHolder);
  const declaredExtras = (declared?.cargos ?? 0) + (declared?.impuestos ?? 0) + (declared?.intereses ?? 0);
  const detailExtras =
    Math.round(
      detail
        .filter((l) => l.line_type === 'cargo' || l.line_type === 'ajuste')
        .reduce((a, l) => a + (Number(l.amount_ars) || 0), 0) * 100,
    ) / 100;
  let expected = null;
  let basis = null;
  if (holderKeys.length > 1) {
    const holders = Math.round(holderKeys.reduce((a, k) => a + byHolder[k], 0) * 100) / 100;
    const extras = declaredExtras || detailExtras;
    expected = Math.round((holders + extras) * 100) / 100;
    basis = `Σ ${holderKeys.length} titulares + ${declaredExtras ? 'cargos declarados' : 'cargos/ajustes del detalle'}`;
  } else if (declared?.total_consumos != null) {
    expected = Math.round((declared.total_consumos + (declaredExtras || detailExtras)) * 100) / 100;
    basis = 'total_consumos + cargos/impuestos';
  } else if (declared?.total_periodo != null) {
    expected = declared.total_periodo;
    basis = 'total_periodo';
  }
  const extractedUsd =
    Math.round(
      detail.filter((l) => l.origin_currency === 'USD').reduce((a, l) => a + (Number(l.amount_usd) || 0), 0) * 100,
    ) / 100;
  const byHolderUsd = declared?.by_holder_usd || {};
  const usdKeys = Object.keys(byHolderUsd);
  const expectedUsd = usdKeys.length
    ? Math.round(usdKeys.reduce((a, k) => a + (Number(byHolderUsd[k]) || 0), 0) * 100) / 100
    : null;
  const deltaUsd = expectedUsd == null ? 0 : Math.round((extractedUsd - expectedUsd) * 100) / 100;
  const okUsd = expectedUsd == null ? null : Math.abs(deltaUsd) <= 0.02;
  const usd = {
    ok: okUsd,
    expected: expectedUsd,
    extracted: extractedUsd,
    delta: deltaUsd,
  };
  if (expected == null) {
    return {
      ok: usd.ok,
      ok_ars: null,
      expected: null,
      extracted,
      delta: 0,
      tolerance_ars: 0,
      basis: null,
      usd,
    };
  }
  const delta = Math.round((extracted - expected) * 100) / 100;
  const toleranceArs = Math.abs(expected) * tolerance;
  const okArs = Math.abs(delta) <= toleranceArs;
  return {
    ok: okArs && okUsd !== false,
    ok_ars: okArs,
    expected,
    extracted,
    delta,
    basis,
    tolerance_ars: Math.round(toleranceArs * 100) / 100,
    usd,
  };
}
