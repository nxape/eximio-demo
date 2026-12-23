export function isRowIncomplete(tx) {
  const row = tx && typeof tx === 'object' ? tx : {};
  const a = row.amount_ars;
  const hasAmount = a !== null && a !== undefined && a !== '' && Number.isFinite(Number(a));
  const d = row.description;
  const hasDesc = d !== null && d !== undefined && String(d).trim() !== '';
  const missing = [];
  if (!hasAmount) missing.push('monto');
  if (!hasDesc) missing.push('descripción');
  return {
    incomplete: missing.length > 0,
    missing,
  };
}
