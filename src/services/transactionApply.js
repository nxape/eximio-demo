import db from '../db/connection.js';
import { learnReference } from './referenceLearning.js';
import { DESCARTAR_INSTANCIA_SQL } from './recurringRules.js';
export function applyReclassification(tx, ownerId, { categoryId, reference } = {}) {
  const applied = {};
  if (categoryId != null && categoryId !== tx.category_id) {
    db.prepare(
      `UPDATE transactions SET category_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND owner_id = ?`,
    ).run(categoryId, tx.id, ownerId);
    db.prepare(
      'INSERT INTO correction_examples (raw_text, original_category_id, corrected_category_id, merchant) VALUES (?, ?, ?, ?)',
    ).run(tx.description, tx.category_id, categoryId, tx.merchant);
    applied.category = true;
  }
  const refSugerida = reference != null && String(reference).trim() ? String(reference).trim() : null;
  const refActual = tx.reference != null && String(tx.reference).trim() ? String(tx.reference).trim() : null;
  if (refSugerida && !refActual) {
    db.prepare(
      `UPDATE transactions SET reference = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND owner_id = ?`,
    ).run(refSugerida, tx.id, ownerId);
    learnReference(tx.description, refSugerida, ownerId, tx.amount_ars);
    applied.reference = true;
  }
  return {
    applied,
  };
}
export function markDuplicateTx(relatedId, baseId, ownerId) {
  const info = db
    .prepare(
      `UPDATE transactions SET is_duplicate = 1, duplicate_of = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND owner_id = ?`,
    )
    .run(baseId, relatedId, ownerId);
  return {
    changes: info.changes,
  };
}
export function deleteTx(id, ownerId) {
  const inst = db.prepare('SELECT recurring_rule_id FROM transactions WHERE id = ? AND owner_id = ?').get(id, ownerId);
  if (inst && inst.recurring_rule_id != null) {
    const info = db.prepare(`${DESCARTAR_INSTANCIA_SQL} AND owner_id = ?`).run(id, ownerId);
    return {
      changes: info.changes,
      descartada: true,
    };
  }
  const info = db.prepare('DELETE FROM transactions WHERE id = ? AND owner_id = ?').run(id, ownerId);
  return {
    changes: info.changes,
  };
}
