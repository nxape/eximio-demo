export const PM_TYPES = ['efectivo', 'credito', 'debito', 'prestamo'];
export const PM_NETWORKS = ['visa', 'master', 'otros'];
export const TYPES_WITH_NETWORK = ['credito'];
const TYPE_LABEL = {
  efectivo: 'Efectivo',
  credito: 'Crédito',
  debito: 'Débito',
  prestamo: 'Préstamo',
};
const NET_LABEL = {
  visa: 'Visa',
  master: 'Master',
  otros: 'Otros',
};
const ISSUER_RULES = [
  [/^banco a$/, 'banco a'],
  [/^banco b$/, 'banco b'],
  [/^billetera$/, 'billetera'],
];
export const ISSUER_MAX_LEN = 40;
const ISSUER_RE = /^[\p{L}\p{M}\p{N} .,'&()\/-]*$/u;
export function isValidIssuerText(raw) {
  if (raw === undefined || raw === null) return true;
  if (typeof raw !== 'string') return false;
  const t = raw.trim();
  return [...t].length <= ISSUER_MAX_LEN && ISSUER_RE.test(t);
}
export const INVALID_ISSUER = Object.freeze({
  code: 'invalid_issuer',
  error: `El emisor puede tener hasta ${ISSUER_MAX_LEN} caracteres: letras, números, espacios y . , ' & - ( ) /`,
});
export function normalizeIssuerNorm(raw) {
  if (raw == null) return null;
  const norm = String(raw).trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');
  return norm || null;
}
export function normalizeIssuerText(raw) {
  const norm = normalizeIssuerNorm(raw);
  if (!norm) return null;
  for (const [re, code] of ISSUER_RULES) {
    if (re.test(norm)) return code;
  }
  return null;
}
export function composeLabel({ type, network, issuer, issuer_display, last4 } = {}) {
  const parts = [TYPE_LABEL[type] || type];
  const emisor = issuer_display || issuer;
  if (emisor) parts.push(emisor);
  if (TYPES_WITH_NETWORK.includes(type) && network) parts.push(NET_LABEL[network] || network);
  let label = parts.join(' ');
  if (last4) label += ` ···${last4}`;
  return label;
}
