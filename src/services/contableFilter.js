export const APPROVAL_CONTABLE = 'aprobada';
export const SETTLEMENT_PAGADO = 'pagado';
export const SETTLEMENT_RESERVADO = 'reservado';
export const SETTLEMENT_DESCARTADO = 'descartado';
export const SETTLEMENT_VIGENTES = Object.freeze([SETTLEMENT_PAGADO, SETTLEMENT_RESERVADO]);
export const HOLD_REASONS = Object.freeze({
  NEGATIVO: 'negativo_grande',
  DUPLICADO: 'posible_duplicado',
  SIN_TARJETA: 'falta_tarjeta',
  SIN_PERIODO: 'falta_periodo',
});
export function decideApproval(row = {}, opts = {}) {
  const threshold = Number.isFinite(Number(opts.negativeThreshold)) ? Number(opts.negativeThreshold) : 0;
  const hold = (reason) => ({
    approval_status: 'pendiente',
    hold_reason: reason,
  });
  if (Number(row.amount_ars) < threshold) return hold(HOLD_REASONS.NEGATIVO);
  if (row.is_duplicate) return hold(HOLD_REASONS.DUPLICADO);
  if (!row.period) return hold(HOLD_REASONS.SIN_PERIODO);
  return {
    approval_status: APPROVAL_CONTABLE,
    hold_reason: null,
  };
}
function prefix(alias) {
  if (!alias) return '';
  return alias.endsWith('.') ? alias : alias + '.';
}
export function contableSql(alias = '') {
  const p = prefix(alias);
  const vigentes = SETTLEMENT_VIGENTES.map((s) => `'${s}'`).join(',');
  return `${p}is_duplicate = 0 AND ${p}approval_status = '${APPROVAL_CONTABLE}' AND ${p}settlement_status IN (${vigentes})`;
}
export function reservadoSql(alias = '') {
  return `${prefix(alias)}payment_method_id IS NULL`;
}
export function esReservado(row) {
  return !!row && row.payment_method_id == null && row.settlement_status !== SETTLEMENT_DESCARTADO;
}
export default contableSql;
