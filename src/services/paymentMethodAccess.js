import db from '../db/connection.js';
import { isMember } from './segmentScope.js';
export const PM_NOT_ALLOWED = Object.freeze({
  status: 403,
  code: 'payment_method_not_allowed',
  error: 'No podés usar ese método de pago en este gasto: no es tuyo ni de alguien con quien compartís el fondo.',
});
export function resolvePaymentMethod(pmId, userId, planId) {
  if (!pmId) return null;
  const pm = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(pmId);
  if (!pm) return null;
  if (pm.user_id === userId) return pm;
  if (pm.is_active && planId && isMember(userId, planId) && isMember(pm.user_id, planId)) return pm;
  return null;
}
export const FUND_NOT_FOUND = Object.freeze({
  status: 404,
  code: 'fund_not_found',
  error: 'Fondo no encontrado',
});
export function fundWriteAllowed(userId, planId) {
  if (planId === undefined || planId === null || planId === '') return true;
  const id = Number(planId);
  return Number.isSafeInteger(id) && id > 0 && isMember(userId, id);
}
export function paymentMethodAllowed(pmId, userId, planId) {
  return !pmId || !!resolvePaymentMethod(pmId, userId, planId);
}
