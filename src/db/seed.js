import db from './connection.js';
export function seedCategories() {
  const catCount = db.prepare('SELECT COUNT(*) as c FROM categories').get().c;
  if (catCount > 0) return false;
  const insertCat = db.prepare('INSERT INTO categories (name, color, icon, sort_order) VALUES (?, ?, ?, ?)');
  const cats = db.transaction(() => {
    insertCat.run('Hogar', '#f59e0b', '🏠', 1);
    insertCat.run('Supermercado', '#22c55e', '🛒', 2);
    insertCat.run('Transporte', '#3b82f6', '🚗', 3);
    insertCat.run('Salud', '#ef4444', '💊', 4);
    insertCat.run('Educación', '#84cc16', '🎓', 5);
    insertCat.run('Personal', '#ec4899', '👤', 6);
    insertCat.run('Estilo de vida', '#06b6d4', '🌿', 7);
    insertCat.run('Salidas', '#f97316', '🎭', 8);
    insertCat.run('Regalos', '#f43f5e', '🎁', 9);
    insertCat.run('Viajes', '#0ea5e9', '✈️', 10);
    insertCat.run('Inversión', '#8b5cf6', '📈', 11);
    insertCat.run('Otros', '#6b7280', '📦', 99);
  });
  cats();
  console.log('✓ Categorías creadas (12 principales)');
  return true;
}
export const SEED_ISSUERS = [
  { code: 'banco a', display_name: 'Banco A', sort_order: 1 },
  { code: 'banco b', display_name: 'Banco B', sort_order: 2 },
  { code: 'billetera', display_name: 'Billetera', sort_order: 3 },
];
export function seedPaymentIssuers() {
  const insert = db.prepare('INSERT OR IGNORE INTO payment_issuers (code, display_name, sort_order) VALUES (?, ?, ?)');
  db.transaction(() => {
    for (const i of SEED_ISSUERS) insert.run(i.code, i.display_name, i.sort_order);
  })();
}

export const DEMO_USER = Object.freeze({
  username: 'demo',
  display_name: 'Demo',
  email: 'demo@example.com',
  role: 'admin',
});

export function seedDemoUser() {
  db.prepare(
    `INSERT INTO users (username, display_name, email, role)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(username) DO NOTHING`,
  ).run(DEMO_USER.username, DEMO_USER.display_name, DEMO_USER.email, DEMO_USER.role);
  const { id } = db.prepare('SELECT id FROM users WHERE username = ?').get(DEMO_USER.username);
  db.prepare(
    `INSERT INTO payment_methods (user_id, type, network, issuer, is_default, is_active, created_by)
     SELECT ?, 'efectivo', NULL, NULL, 0, 1, ?
     WHERE NOT EXISTS (
       SELECT 1 FROM payment_methods WHERE user_id = ? AND type = 'efectivo' AND is_active = 1
     )`,
  ).run(id, id, id);
  return id;
}

export async function runSeed() {
  seedCategories();
  seedPaymentIssuers();
  seedDemoUser();
  console.log('✓ Usuario demo listo');
}
