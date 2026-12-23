function uidInt(userId) {
  const n = Number(userId);
  if (!Number.isSafeInteger(n)) throw new Error('readScope: userId inválido');
  return n;
}
const col = (alias, name) => (alias ? `${alias}.${name}` : name);
function memberPlans(uidSql) {
  return `(SELECT bm_rs.budget_plan_id FROM budget_members bm_rs WHERE bm_rs.user_id = ${uidSql})`;
}
export function readScopeSql(userId, alias = '') {
  const uid = uidInt(userId);
  return `(${col(alias, 'owner_id')} = ${uid} OR (${col(alias, 'visibility')} = 'shared' AND ${col(alias, 'budget_plan_id')} IN ${memberPlans(uid)}))`;
}
export function readScopeSqlNamed(alias = '', param = 'userId') {
  const p = `@${param}`;
  return `(${col(alias, 'owner_id')} = ${p} OR (${col(alias, 'visibility')} = 'shared' AND ${col(alias, 'budget_plan_id')} IN ${memberPlans(p)}))`;
}
