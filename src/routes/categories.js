import { Router } from 'express';
import db from '../db/connection.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { OTROS_CATEGORY_ID } from '../services/lote/filas.js';
const router = Router();
router.use(requireAuth);
const OTROS_NAME = 'Otros';
function httpError(status, code) {
  return Object.assign(new Error(code), {
    status,
  });
}
function findOtros() {
  return db.prepare('SELECT id FROM categories WHERE name = ?').get(OTROS_NAME);
}
function isReserved(cat) {
  return cat.name === OTROS_NAME || cat.id === OTROS_CATEGORY_ID;
}
function parseId(raw) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}
function normalizeName(name) {
  return typeof name === 'string' ? name.trim() : '';
}
function nameTaken(name, exceptId = null) {
  return !!db.prepare('SELECT 1 FROM categories WHERE lower(name) = lower(?) AND id IS NOT ?').get(name, exceptId);
}
function validateParent(rawParentId, selfId = null) {
  if (rawParentId === undefined || rawParentId === null || rawParentId === '')
    return {
      parentId: null,
    };
  const parentId = parseId(rawParentId);
  if (parentId === null)
    return {
      error: 'parent_id_invalido',
    };
  if (parentId === selfId)
    return {
      error: 'parent_id_es_ella_misma',
    };
  const parent = db.prepare('SELECT id, parent_id FROM categories WHERE id = ?').get(parentId);
  if (!parent)
    return {
      error: 'parent_id_inexistente',
    };
  if (parent.parent_id !== null)
    return {
      error: 'parent_id_no_es_raiz',
    };
  if (selfId !== null && db.prepare('SELECT 1 FROM categories WHERE parent_id = ?').get(selfId)) {
    return {
      error: 'categoria_con_hijos_no_puede_ser_hija',
    };
  }
  return {
    parentId,
  };
}
router.get('/', (req, res) => {
  const all = db.prepare('SELECT * FROM categories ORDER BY sort_order, name').all();
  const roots = all.filter((c) => !c.parent_id);
  const children = all.filter((c) => c.parent_id);
  const tree = roots.map((r) => ({
    ...r,
    children: children.filter((c) => c.parent_id === r.id),
  }));
  res.json(tree);
});
router.get('/flat', (req, res) => {
  const all = db.prepare('SELECT * FROM categories ORDER BY sort_order, name').all();
  res.json(all);
});
router.post('/', requireAdmin, (req, res, next) => {
  try {
    const { parent_id, color = '#6366f1', icon = '💰', sort_order = 0 } = req.body;
    const name = normalizeName(req.body.name);
    if (!name)
      return res.status(400).json({
        error: 'Nombre requerido',
      });
    if (nameTaken(name))
      return res.status(409).json({
        error: 'nombre_duplicado',
      });
    const parent = validateParent(parent_id);
    if (parent.error)
      return res.status(400).json({
        error: parent.error,
      });
    const result = db
      .prepare('INSERT INTO categories (name, parent_id, color, icon, sort_order) VALUES (?, ?, ?, ?, ?)')
      .run(name, parent.parentId, color, icon, sort_order);
    res.status(201).json(db.prepare('SELECT * FROM categories WHERE id = ?').get(result.lastInsertRowid));
  } catch (e) {
    next(e);
  }
});
router.patch('/:id', requireAdmin, (req, res, next) => {
  try {
    const { color, icon, sort_order } = req.body;
    const id = parseId(req.params.id);
    const cat = id && db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
    if (!cat)
      return res.status(404).json({
        error: 'No encontrada',
      });
    let name = cat.name;
    if (req.body.name !== undefined) {
      name = normalizeName(req.body.name);
      if (isReserved(cat) && name !== cat.name)
        return res.status(409).json({
          error: 'categoria_reservada',
        });
      if (!name)
        return res.status(400).json({
          error: 'Nombre requerido',
        });
      if (nameTaken(name, cat.id))
        return res.status(409).json({
          error: 'nombre_duplicado',
        });
    }
    let parentId = cat.parent_id;
    if ('parent_id' in req.body) {
      const parent = validateParent(req.body.parent_id, cat.id);
      if (parent.error)
        return res.status(400).json({
          error: parent.error,
        });
      parentId = parent.parentId;
    }
    db.prepare('UPDATE categories SET name = ?, parent_id = ?, color = ?, icon = ?, sort_order = ? WHERE id = ?').run(
      name,
      parentId,
      color ?? cat.color,
      icon ?? cat.icon,
      sort_order ?? cat.sort_order,
      cat.id,
    );
    res.json(db.prepare('SELECT * FROM categories WHERE id = ?').get(cat.id));
  } catch (e) {
    next(e);
  }
});
function reassignBudgets(catId, otrosId) {
  const findSameKey = db.prepare(`
    SELECT id FROM budgets
    WHERE category_id = @otrosId AND year = @year AND month = @month
      AND ((@planId IS NOT NULL AND budget_plan_id = @planId)
        OR (@planId IS NULL AND budget_plan_id IS NULL AND owner_id = @ownerId))
  `);
  const findOwnerClash = db.prepare(
    'SELECT id FROM budgets WHERE category_id = ? AND owner_id = ? AND year = ? AND month = ?',
  );
  const addAmount = db.prepare('UPDATE budgets SET amount_ars = amount_ars + ? WHERE id = ?');
  const remove = db.prepare('DELETE FROM budgets WHERE id = ?');
  const move = db.prepare('UPDATE budgets SET category_id = ? WHERE id = ?');
  let merged = 0;
  let moved = 0;
  for (const b of db.prepare('SELECT * FROM budgets WHERE category_id = ?').all(catId)) {
    const target = findSameKey.get({
      otrosId,
      year: b.year,
      month: b.month,
      planId: b.budget_plan_id,
      ownerId: b.owner_id,
    });
    if (target) {
      addAmount.run(b.amount_ars, target.id);
      remove.run(b.id);
      merged++;
      continue;
    }
    if (findOwnerClash.get(otrosId, b.owner_id, b.year, b.month)) throw httpError(409, 'conflicto_presupuestos');
    move.run(otrosId, b.id);
    moved++;
  }
  return {
    merged,
    moved,
  };
}
const deleteCategoryReassigning = db.transaction((catId, otrosId) => {
  const run = (sql) => db.prepare(sql).run(otrosId, catId).changes;
  const counts = {
    transactions: run('UPDATE transactions SET category_id = ? WHERE category_id = ?'),
    subcategories_in_transactions: run('UPDATE transactions SET subcategory_id = ? WHERE subcategory_id = ?'),
    correction_examples:
      run('UPDATE correction_examples SET original_category_id = ? WHERE original_category_id = ?') +
      run('UPDATE correction_examples SET corrected_category_id = ? WHERE corrected_category_id = ?'),
    children_to_root: db.prepare('UPDATE categories SET parent_id = NULL WHERE parent_id = ?').run(catId).changes,
  };
  counts.budgets = reassignBudgets(catId, otrosId);
  db.prepare('DELETE FROM categories WHERE id = ?').run(catId);
  const orphans = db.pragma('foreign_key_check').filter((v) => v.parent === 'categories');
  if (orphans.length) throw new Error('BUG-111 FK check: ' + JSON.stringify(orphans));
  return counts;
});
router.delete('/:id', requireAdmin, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const cat = id && db.prepare('SELECT id, name FROM categories WHERE id = ?').get(id);
    if (!cat)
      return res.status(404).json({
        error: 'No encontrada',
      });
    if (isReserved(cat))
      return res.status(409).json({
        error: 'categoria_reservada',
      });
    const otros = findOtros();
    if (!otros)
      return res.status(409).json({
        error: 'categoria_otros_inexistente',
      });
    const reassigned = deleteCategoryReassigning(cat.id, otros.id);
    res.json({
      ok: true,
      reassigned_to: otros.id,
      reassigned,
    });
  } catch (e) {
    if (e.status === 409)
      return res.status(409).json({
        error: e.message,
      });
    next(e);
  }
});
export default router;
