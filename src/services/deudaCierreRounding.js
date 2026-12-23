export function distributeRoundingResidue(rows, totalArs, opts = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const amountKey = opts.amountKey || 'total_ars';
  const rawKey = opts.rawKey || amountKey + '_raw';
  const out = rows.map((r) => ({
    ...r,
  }));
  const sumRows = out.reduce((a, r) => a + (Number(r[amountKey]) || 0), 0);
  let residue = Math.round((Number(totalArs) || 0) - sumRows);
  if (residue === 0) return out;
  const maxResidue = out.length;
  if (Math.abs(residue) > maxResidue) return out;
  const dir = residue > 0 ? 1 : -1;
  const deltaOf = (r) => {
    const raw = Number(r[rawKey]);
    if (!Number.isFinite(raw)) return 0;
    return raw - (Number(r[amountKey]) || 0);
  };
  const order = out
    .map((r, i) => ({
      i,
      d: deltaOf(r),
      pm: Number(r.payment_method_id) || 0,
    }))
    .sort((a, b) => (dir === 1 ? b.d - a.d : a.d - b.d) || a.pm - b.pm);
  for (let k = 0; residue !== 0; k++) {
    const target = out[order[k % order.length].i];
    target[amountKey] = (Number(target[amountKey]) || 0) + dir;
    target.rounding_adjusted = true;
    residue -= dir;
  }
  return out;
}
