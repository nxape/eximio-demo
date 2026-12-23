import db from '../db/connection.js';
import { deriveVisibility } from './budgetPlanService.js';
import { maskEmail, normalizeEmail } from './email.js';
export const ADMIN_ROLES = Object.freeze(['owner', 'admin']);
export const INVITE_ROLES = Object.freeze(['admin', 'member']);
export const INVITE_TTL_DAYS = 14;
export const MAX_INVITES_PER_ADMIN_PER_DAY = 20;
export const MAX_PENDING_PER_FUND = 20;
export const REJECT_COOLDOWN_DAYS = 7;
export const DECIDED_LIST_DAYS = 30;
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const nowPlus = (modifier) => `strftime('%Y-%m-%dT%H:%M:%fZ','now','${modifier}')`;
export class FundError extends Error {
  constructor(code, status, extra = {}) {
    super(code);
    this.name = 'FundError';
    this.code = code;
    this.status = status;
    this.extra = extra;
  }
}
const notFound = () => new FundError('not_found', 404);
export function normalizeRole(role) {
  return ADMIN_ROLES.includes(role) ? 'admin' : 'member';
}
export function memberRole(userId, planId) {
  const row = db
    .prepare('SELECT role FROM budget_members WHERE user_id = ? AND budget_plan_id = ?')
    .get(Number(userId), Number(planId));
  return row ? normalizeRole(row.role) : null;
}
export function isFundAdmin(userId, planId) {
  return memberRole(userId, planId) === 'admin';
}
function requireMember(userId, planId) {
  const role = memberRole(userId, planId);
  if (!role) throw notFound();
  return role;
}
function requireFundAdmin(userId, planId) {
  if (requireMember(userId, planId) !== 'admin') throw new FundError('not_admin', 403);
}
const adminCount = (planId) =>
  db
    .prepare(
      `SELECT COUNT(*) AS n FROM budget_members WHERE budget_plan_id = ? AND role IN (${ADMIN_ROLES.map(() => '?').join(',')})`,
    )
    .get(planId, ...ADMIN_ROLES).n;
const memberCount = (planId) =>
  db.prepare('SELECT COUNT(*) AS n FROM budget_members WHERE budget_plan_id = ?').get(planId).n;
function assertFundKeepsAdmin(planId) {
  if (memberCount(planId) > 0 && adminCount(planId) < 1) throw new FundError('last_admin', 409);
}
function recomputeVisibility(planId) {
  db.prepare('UPDATE transactions SET visibility = ? WHERE budget_plan_id = ?').run(deriveVisibility(planId), planId);
}
export function createFund(userId, { name, type, start_date = null, end_date = null }) {
  return db.transaction(() => {
    const id = Number(
      db
        .prepare('INSERT INTO budget_plans (name, owner_id, type, start_date, end_date) VALUES (?, ?, ?, ?, ?)')
        .run(name, userId, type, start_date, end_date).lastInsertRowid,
    );
    db.prepare("INSERT INTO budget_members (budget_plan_id, user_id, role) VALUES (?, ?, 'admin')").run(id, userId);
    return id;
  })();
}
export function assertCanEditFund(userId, planId) {
  requireFundAdmin(userId, planId);
}
export function deleteFund(adminId, planId) {
  const deleted = db.transaction(() => {
    requireFundAdmin(adminId, planId);
    const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE budget_plan_id = ?`).get(planId).n;
    const counts = {
      transactions: count('transactions'),
      incomes: count('incomes'),
      contributions: count('fund_contributions'),
    };
    const reglas = count('recurring_rules');
    if (reglas > 0) counts.recurring_rules = reglas;
    if (Object.values(counts).some((n) => n > 0)) throw new FundError('fund_not_empty', 409, counts);
    const budgetRows = deleteFundBudgets(planId);
    db.prepare('DELETE FROM budget_plans WHERE id = ?').run(planId);
    assertNoRowsPointTo(planId);
    return budgetRows;
  })();
  if (deleted.length > 0) {
    console.log(
      `[deleteFund] plan=${planId} admin=${adminId} budgets_deleted=${deleted.length} rows=${JSON.stringify(deleted)}`,
    );
  }
  return {
    ok: true,
    budgets_deleted: deleted.length,
  };
}
function assertNoRowsPointTo(planId) {
  const refs = db
    .prepare(
      `
    SELECT m.name AS tbl, f."from" AS col
    FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) f
    WHERE m.type = 'table' AND f."table" = 'budget_plans'
  `,
    )
    .all();
  const dangling = refs.filter(({ tbl, col }) =>
    db.prepare(`SELECT 1 FROM "${tbl}" WHERE "${col}" = ? LIMIT 1`).get(planId),
  );
  if (dangling.length > 0) {
    throw new Error(
      `deleteFund: quedan filas apuntando al fondo ${planId} en ${dangling.map((r) => r.tbl).join(', ')}`,
    );
  }
}
function deleteFundBudgets(planId) {
  const rows = db
    .prepare('SELECT id, category_id, year, month, amount_ars FROM budgets WHERE budget_plan_id = ? ORDER BY id')
    .all(planId);
  if (rows.length > 0) db.prepare('DELETE FROM budgets WHERE budget_plan_id = ?').run(planId);
  return rows;
}
export function listMembers(userId, planId) {
  requireMember(userId, planId);
  return db
    .prepare(
      `
    SELECT bm.user_id, u.display_name, bm.role
    FROM budget_members bm JOIN users u ON u.id = bm.user_id
    WHERE bm.budget_plan_id = ?
    ORDER BY u.display_name
  `,
    )
    .all(planId)
    .map((r) => ({
      user_id: r.user_id,
      display_name: r.display_name,
      role: normalizeRole(r.role),
      is_me: r.user_id === Number(userId),
    }));
}
export function changeRole(adminId, planId, userId, role) {
  return db.transaction(() => {
    requireFundAdmin(adminId, planId);
    if (!INVITE_ROLES.includes(role)) throw new FundError('invalid_role', 400);
    const changed = db
      .prepare('UPDATE budget_members SET role = ? WHERE budget_plan_id = ? AND user_id = ?')
      .run(role, planId, userId).changes;
    if (changed !== 1) throw new FundError('not_member', 404);
    assertFundKeepsAdmin(planId);
    return {
      user_id: Number(userId),
      role,
    };
  })();
}
function dropMembership(planId, userId) {
  const changed = db
    .prepare('DELETE FROM budget_members WHERE budget_plan_id = ? AND user_id = ?')
    .run(planId, userId).changes;
  if (changed !== 1) return false;
  db.prepare('DELETE FROM income_allocations WHERE budget_plan_id = ? AND user_id = ?').run(planId, userId);
  recomputeVisibility(planId);
  return true;
}
export function leave(userId, planId) {
  return db.transaction(() => {
    requireMember(userId, planId);
    if (memberCount(planId) === 1) throw new FundError('last_member', 409);
    dropMembership(planId, userId);
    assertFundKeepsAdmin(planId);
    return {
      ok: true,
    };
  })();
}
export function removeMember(actorId, planId, userId) {
  if (Number(actorId) === Number(userId)) return leave(actorId, planId);
  return db.transaction(() => {
    requireFundAdmin(actorId, planId);
    if (!dropMembership(planId, userId)) throw new FundError('not_member', 404);
    assertFundKeepsAdmin(planId);
    return {
      ok: true,
    };
  })();
}
function expireForFund(planId) {
  db.prepare(
    `UPDATE fund_invitations SET status = 'expired' WHERE budget_plan_id = ? AND status = 'pending' AND expires_at <= ${NOW}`,
  ).run(planId);
}
function expireForInvitee(email) {
  db.prepare(
    `UPDATE fund_invitations SET status = 'expired' WHERE invitee_email = ? AND status = 'pending' AND expires_at <= ${NOW}`,
  ).run(email);
}
function myEmail(userId) {
  return (
    db
      .prepare("SELECT lower(email) AS e FROM users WHERE id = ? AND status = 'active' AND email IS NOT NULL")
      .get(Number(userId))?.e ?? null
  );
}
const INVITER_STILL_VALID_SQL = `
  EXISTS (SELECT 1 FROM budget_members bm JOIN users iu ON iu.id = bm.user_id
           WHERE bm.budget_plan_id = fi.budget_plan_id AND bm.user_id = fi.invited_by
             AND bm.role IN (${ADMIN_ROLES.map((r) => `'${r}'`).join(',')})
             AND iu.status = 'active')`;
function inviterStillValid(invId) {
  return !!db.prepare(`SELECT 1 FROM fund_invitations fi WHERE fi.id = ? AND ${INVITER_STILL_VALID_SQL}`).get(invId);
}
export function invite(adminId, planId, { email, role } = {}) {
  return db.transaction(() => {
    requireFundAdmin(adminId, planId);
    if (!INVITE_ROLES.includes(role)) throw new FundError('invalid_role', 400);
    const mail = normalizeEmail(email);
    if (!mail) throw new FundError('invalid_email', 400);
    const adminEmail = db.prepare('SELECT lower(email) AS e FROM users WHERE id = ?').get(Number(adminId))?.e ?? null;
    if (adminEmail === mail) throw new FundError('self_invite', 400);
    expireForFund(planId);
    const sentToday = db
      .prepare(
        `
      SELECT COUNT(*) AS n FROM fund_invitations WHERE invited_by = ? AND created_at > ${nowPlus('-1 day')}
    `,
      )
      .get(adminId).n;
    if (sentToday >= MAX_INVITES_PER_ADMIN_PER_DAY) throw new FundError('invite_cap', 429);
    const pendingInFund = db
      .prepare(
        `
      SELECT COUNT(*) AS n FROM fund_invitations WHERE budget_plan_id = ? AND status = 'pending' AND expires_at > ${NOW}
    `,
      )
      .get(planId).n;
    if (pendingInFund >= MAX_PENDING_PER_FUND) throw new FundError('invite_cap', 429);
    const publicOf = (expiresAt) => ({
      status: 'pending',
      role,
      email_masked: maskEmail(mail),
      expires_at: expiresAt,
    });
    const isMemberAlready = db
      .prepare(
        `
      SELECT 1 FROM budget_members bm JOIN users u ON u.id = bm.user_id
      WHERE bm.budget_plan_id = ? AND lower(u.email) = ?
    `,
      )
      .get(planId, mail);
    if (isMemberAlready) {
      return {
        public: publicOf(db.prepare(`SELECT ${nowPlus(`+${INVITE_TTL_DAYS} days`)} AS e`).get().e),
        jobId: null,
      };
    }
    const pending = db
      .prepare(
        `
      SELECT 1 FROM fund_invitations
      WHERE budget_plan_id = ? AND invitee_email = ? AND status = 'pending' AND expires_at > ${NOW}
    `,
      )
      .get(planId, mail);
    if (pending) throw new FundError('already_invited', 409);
    const rejected = db
      .prepare(
        `
      SELECT 1 FROM fund_invitations
      WHERE budget_plan_id = ? AND invitee_email = ? AND status = 'rejected'
        AND decided_at > ${nowPlus(`-${REJECT_COOLDOWN_DAYS} days`)}
    `,
      )
      .get(planId, mail);
    if (rejected) throw new FundError('recently_rejected', 409);
    const id = Number(
      db
        .prepare(
          `
      INSERT INTO fund_invitations (budget_plan_id, invitee_email, role, invited_by, expires_at)
      VALUES (?, ?, ?, ?, ${nowPlus(`+${INVITE_TTL_DAYS} days`)})
    `,
        )
        .run(planId, mail, role, adminId).lastInsertRowid,
    );
    const row = db.prepare('SELECT expires_at FROM fund_invitations WHERE id = ?').get(id);
    return {
      public: publicOf(row.expires_at),
      jobId: id,
    };
  })();
}
export function listFundInvitations(adminId, planId) {
  return db.transaction(() => {
    requireFundAdmin(adminId, planId);
    expireForFund(planId);
    return db
      .prepare(
        `
      SELECT fi.id, fi.invitee_email, fi.role, fi.status, u.display_name AS invited_by_name,
             fi.invited_by, fi.created_at, fi.expires_at, fi.decided_at
      FROM fund_invitations fi JOIN users u ON u.id = fi.invited_by
      WHERE fi.budget_plan_id = ?
        AND (fi.status = 'pending' OR COALESCE(fi.decided_at, fi.expires_at) > ${nowPlus(`-${DECIDED_LIST_DAYS} days`)})
      ORDER BY fi.created_at DESC, fi.id DESC
    `,
      )
      .all(planId)
      .map(({ invitee_email: mail, invited_by: by, ...r }) => ({
        ...r,
        email_masked: mail ? maskEmail(mail) : null,
        invited_by_me: by === Number(adminId),
      }));
  })();
}
function decide(invId, status, decidedBy) {
  return (
    db
      .prepare(
        `
    UPDATE fund_invitations SET status = ?, decided_by = ?, decided_at = ${NOW}
    WHERE id = ? AND status = 'pending' AND expires_at > ${NOW}
  `,
      )
      .run(status, decidedBy, invId).changes === 1
  );
}
function lostTransition(invId) {
  const cur = db.prepare('SELECT status FROM fund_invitations WHERE id = ?').get(invId);
  if (cur?.status === 'pending') {
    db.prepare(
      `UPDATE fund_invitations SET status = 'expired' WHERE id = ? AND status = 'pending' AND expires_at <= ${NOW}`,
    ).run(invId);
    return new FundError('expired', 409);
  }
  if (cur?.status === 'expired') return new FundError('expired', 409);
  return new FundError('not_pending', 409, {
    status: cur?.status ?? null,
  });
}
function throwAfterCommit(fn) {
  const out = db.transaction(fn)();
  if (out instanceof FundError) throw out;
  return out;
}
export function revoke(adminId, planId, invId) {
  return throwAfterCommit(() => {
    requireFundAdmin(adminId, planId);
    const inv = db.prepare('SELECT id FROM fund_invitations WHERE id = ? AND budget_plan_id = ?').get(invId, planId);
    if (!inv) throw notFound();
    if (!decide(invId, 'revoked', adminId)) {
      const err = lostTransition(invId);
      return err.code === 'expired'
        ? new FundError('not_pending', 409, {
            status: 'expired',
          })
        : err;
    }
    return {
      ok: true,
      status: 'revoked',
    };
  });
}
export function listMyInvitations(userId) {
  const mail = myEmail(userId);
  if (!mail) return [];
  return db.transaction(() => {
    expireForInvitee(mail);
    return db
      .prepare(
        `
      SELECT fi.id, bp.name AS fund_name, bp.type AS fund_type, fi.role,
             u.display_name AS invited_by_name, fi.created_at, fi.expires_at
      FROM fund_invitations fi
      JOIN budget_plans bp ON bp.id = fi.budget_plan_id
      JOIN users u ON u.id = fi.invited_by
      WHERE fi.invitee_email = ? AND fi.status = 'pending' AND fi.expires_at > ${NOW}
        AND ${INVITER_STILL_VALID_SQL}
      ORDER BY fi.created_at DESC, fi.id DESC
    `,
      )
      .all(mail)
      .map(({ fund_name: name, fund_type: type, ...r }) => ({
        ...r,
        fund: {
          name,
          type,
        },
      }));
  })();
}
function myInvitation(userId, invId) {
  const mail = myEmail(userId);
  const inv = db.prepare('SELECT * FROM fund_invitations WHERE id = ?').get(Number(invId));
  if (!inv || !mail || inv.invitee_email !== mail) throw notFound();
  return inv;
}
export function accept(userId, invId) {
  return throwAfterCommit(() => {
    const inv = myInvitation(userId, invId);
    if (!inviterStillValid(inv.id)) {
      return decide(inv.id, 'revoked', null) ? notFound() : lostTransition(inv.id);
    }
    if (!decide(inv.id, 'accepted', userId)) return lostTransition(inv.id);
    db.prepare('INSERT OR IGNORE INTO budget_members (budget_plan_id, user_id, role) VALUES (?, ?, ?)').run(
      inv.budget_plan_id,
      userId,
      inv.role,
    );
    recomputeVisibility(inv.budget_plan_id);
    return {
      ok: true,
      plan_id: inv.budget_plan_id,
      role: memberRole(userId, inv.budget_plan_id),
    };
  });
}
export function reject(userId, invId) {
  return throwAfterCommit(() => {
    const inv = myInvitation(userId, invId);
    if (!decide(inv.id, 'rejected', userId)) return lostTransition(inv.id);
    return {
      ok: true,
    };
  });
}
