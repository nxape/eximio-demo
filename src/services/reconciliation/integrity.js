export const RECON_INTEGRITY_TOLERANCE = 0.01;
function sumField(lines, field) {
  let total = 0;
  for (const l of lines || []) {
    const v = Number(l?.[field]);
    if (Number.isFinite(v)) total += v;
  }
  return total;
}
export function declaredExpected(declared) {
  if (!declared || typeof declared !== 'object') return null;
  const totalPeriodo = Number(declared.total_periodo);
  if (Number.isFinite(totalPeriodo)) return totalPeriodo;
  const parts = ['consumos', 'cuotas', 'cargos', 'impuestos', 'intereses', 'comisiones'];
  let any = false;
  let sum = 0;
  for (const p of parts) {
    const v = Number(declared[p]);
    if (Number.isFinite(v)) {
      any = true;
      sum += v;
    }
  }
  return any ? sum : null;
}
export function checkIntegrity(statementLines = [], declaredSubtotals = {}, opts = {}) {
  const tolerance = opts.tolerance ?? RECON_INTEGRITY_TOLERANCE;
  const detail = (Array.isArray(statementLines) ? statementLines : []).filter((l) => l && l.line_type !== 'pago');
  const extracted = Math.round(sumField(detail, 'amount_ars') * 100) / 100;
  const expected = declaredExpected(declaredSubtotals);
  if (expected == null) {
    return {
      ok: null,
      expected: null,
      extracted,
      delta: 0,
      tolerance_ars: 0,
    };
  }
  const delta = Math.round((extracted - expected) * 100) / 100;
  const toleranceArs = Math.abs(expected) * tolerance;
  const ok = Math.abs(delta) <= toleranceArs;
  return {
    ok,
    expected,
    extracted,
    delta,
    tolerance_ars: Math.round(toleranceArs * 100) / 100,
  };
}
