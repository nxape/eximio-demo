import db from '../db/connection.js';
import {
  allocationFor,
  userIncomeForMonth,
  userAllocatedOut,
  memberUserIds,
  isMember,
  fundSegment,
  globalSegment,
  ingresosDelMes,
  gastosTotalsDelMes,
} from './segmentScope.js';
import { contableSql } from './contableFilter.js';
export { allocationFor, userIncomeForMonth, userAllocatedOut, memberUserIds, isMember };
export function getDefaultPlanId(userId) {
  const row = db
    .prepare(
      `
    SELECT budget_plan_id FROM budget_members
    WHERE user_id = ? AND is_default = 1
    LIMIT 1
  `,
    )
    .get(userId);
  return row ? row.budget_plan_id : null;
}
export function getPlan(planId) {
  if (!planId) return null;
  return db.prepare('SELECT * FROM budget_plans WHERE id = ?').get(planId) || null;
}
export function isFundShared(planId) {
  if (!planId) return false;
  return db.prepare('SELECT COUNT(*) c FROM budget_members WHERE budget_plan_id = ?').get(planId).c > 1;
}
export function deriveVisibility(planId) {
  return isFundShared(planId) ? 'shared' : 'private';
}
export function canEditTransaction(tx, userId) {
  if (!tx) return false;
  if (tx.owner_id === userId) return true;
  return tx.visibility === 'shared' && isMember(userId, tx.budget_plan_id);
}
export const FUND_KEY_CANONICAL = 'budget_plan_id';
export const FUND_KEY_ALIAS = 'plan_id';
export function resolveFundId(source) {
  const raw = source?.[FUND_KEY_CANONICAL] ?? source?.[FUND_KEY_ALIAS];
  if (raw === undefined || raw === null)
    return {
      mode: 'legacy',
    };
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0)
    return {
      mode: 'invalid',
      key: FUND_KEY_CANONICAL,
    };
  return {
    mode: 'fund',
    id,
  };
}
export function resolveFundIdOrDefault(source, userId) {
  const r = resolveFundId(source);
  if (r.mode === 'fund' || r.mode === 'invalid') return r;
  const def = getDefaultPlanId(userId);
  return def
    ? {
        mode: 'fund',
        id: def,
      }
    : {
        mode: 'no-default',
      };
}
export function computePresupuesto(planId, monthKey, fallbackUserId) {
  if (!planId && !fallbackUserId) return 0;
  return ingresosDelMes(planId ? fundSegment(planId) : globalSegment(fallbackUserId), monthKey);
}
export function computeGastado(planId, monthKey, fallbackUserId) {
  return gastosTotalsDelMes(planId ? fundSegment(planId) : globalSegment(fallbackUserId), monthKey).total_ars;
}
export function computeContributions(planId) {
  const total = db
    .prepare(
      `
    SELECT COALESCE(SUM(amount_ars), 0) AS s FROM fund_contributions WHERE budget_plan_id = ?
  `,
    )
    .get(planId).s;
  const byUser = db
    .prepare(
      `
    SELECT fc.user_id, u.display_name, COALESCE(SUM(fc.amount_ars), 0) AS total_ars
    FROM fund_contributions fc
    JOIN users u ON u.id = fc.user_id
    WHERE fc.budget_plan_id = ?
    GROUP BY fc.user_id
    ORDER BY total_ars DESC
  `,
    )
    .all(planId);
  return {
    total_ars: total,
    by_user: byUser,
  };
}
export function computeContributionsRecurrente(planId, monthKey) {
  const byUser = [];
  let total = 0;
  for (const uid of memberUserIds(planId)) {
    const amount = allocationFor(uid, planId, monthKey);
    const u = db.prepare('SELECT display_name FROM users WHERE id = ?').get(uid);
    byUser.push({
      user_id: uid,
      display_name: u ? u.display_name : String(uid),
      total_ars: amount,
    });
    total += amount;
  }
  byUser.sort((a, b) => b.total_ars - a.total_ars);
  return {
    total_ars: total,
    by_user: byUser,
  };
}
export function computeFundGastadoProyecto(planId) {
  const row = db
    .prepare(
      `
    SELECT COALESCE(SUM(amount_ars), 0) AS s
    FROM transactions
    WHERE budget_plan_id = ? AND ${contableSql()}
  `,
    )
    .get(planId);
  return row.s;
}
export function computeFundDashboard(plan, monthKey, fallbackUserId) {
  if (!plan) return null;
  if (plan.type === 'proyecto') {
    const contribs = computeContributions(plan.id);
    const aportado_ars = contribs.total_ars;
    const gastado_ars = computeFundGastadoProyecto(plan.id);
    const disponible_ars = aportado_ars - gastado_ars;
    return {
      mode: 'proyecto',
      aportado_ars,
      gastado_ars,
      disponible_ars,
      toco_fondo: disponible_ars <= 0,
      contributors: contribs.by_user,
    };
  }
  const presupuesto_ars = computePresupuesto(plan.id, monthKey, fallbackUserId);
  const gastado_ars = computeGastado(plan.id, monthKey, fallbackUserId);
  const disponible_ars = presupuesto_ars - gastado_ars;
  const contribs = computeContributionsRecurrente(plan.id, monthKey);
  return {
    mode: 'recurrente',
    presupuesto_ars,
    gastado_ars,
    disponible_ars,
    toco_fondo: disponible_ars <= 0,
    contributors: contribs.by_user,
  };
}
