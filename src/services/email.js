export const MAX_EMAIL_LEN = 254;
export const MAX_LOCAL_LEN = 64;

const LOCAL_RE = /^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+$/;
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const TLD_RE = /^[a-z]{2,}$/;

export function normalizeEmail(raw) {
  if (typeof raw !== 'string' || raw.length > 1024) return null;
  const v = raw.normalize('NFC').trim().toLowerCase();
  if (!v || v.length > MAX_EMAIL_LEN) return null;
  if (!/^[\x21-\x7e]+$/.test(v)) return null;
  if (/[,;<>"()[\]\\]/.test(v)) return null;
  const parts = v.split('@');
  if (parts.length !== 2) return null;
  const [local, domain] = parts;
  if (!local || local.length > MAX_LOCAL_LEN || !LOCAL_RE.test(local)) return null;
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null;
  const labels = domain.split('.');
  if (labels.length < 2 || labels.some((l) => !LABEL_RE.test(l))) return null;
  if (!TLD_RE.test(labels[labels.length - 1])) return null;
  return v;
}

export function maskEmail(email) {
  const e = String(email || '');
  const i = e.lastIndexOf('@');
  if (i < 0) return '•••';
  return `${e.slice(0, Math.min(2, i))}•••@${e.slice(i + 1)}`;
}
