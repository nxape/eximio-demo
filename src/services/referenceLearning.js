import db from '../db/connection.js';
export function normalizeDesc(s) {
  if (!s) return '';
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');
}
export function learnReference(rawDescription, reference, ownerId, amountArs = null) {
  const ref = reference != null && String(reference).trim() ? String(reference).trim() : null;
  if (!ref) return;
  const normDesc = normalizeDesc(rawDescription);
  if (!normDesc) return;
  const amount = Number.isFinite(amountArs) ? amountArs : null;
  db.prepare(
    `
    INSERT INTO reference_patterns (owner_id, norm_desc, reference, amount_ars)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(owner_id, norm_desc) DO UPDATE SET
      use_count = use_count + 1,
      reference = excluded.reference,
      amount_ars = excluded.amount_ars,
      last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
  `,
  ).run(ownerId, normDesc, ref, amount);
}
export function findEqualUnreferenced(ownerId, description, amountArs) {
  return db
    .prepare(
      `
    SELECT * FROM transactions
    WHERE owner_id = ? AND description = ? AND amount_ars = ?
      AND (reference IS NULL OR TRIM(reference) = '')
  `,
    )
    .all(ownerId, description, amountArs);
}
export function propagateReference(ownerId, description, amountArs, reference, { overwrite = false } = {}) {
  const guard = overwrite ? '' : ` AND (reference IS NULL OR TRIM(reference) = '')`;
  const result = db
    .prepare(
      `
    UPDATE transactions
    SET reference = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE owner_id = ? AND description = ? AND amount_ars = ?${guard}
  `,
    )
    .run(reference, ownerId, description, amountArs);
  return {
    updated: result.changes,
  };
}
