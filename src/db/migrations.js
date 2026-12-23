import db from './connection.js';

export const PM_UNIQUE_KEY_EXPRS = Object.freeze([
  'user_id',
  'type',
  "COALESCE(network,'')",
  'COALESCE(issuer_id,0)',
  "CASE WHEN issuer_id IS NULL THEN issuer_norm ELSE '' END",
]);
export const PM_UNIQUE_KEY_MATCH_SQL = PM_UNIQUE_KEY_EXPRS.map((e) => `${e} IS ?`).join(' AND ');

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS load_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id   INTEGER NOT NULL REFERENCES users(id),
      source     TEXT NOT NULL DEFAULT 'manual',
      origin     TEXT NOT NULL DEFAULT 'chat',
      rows_read  INTEGER,
      pendientes_iniciales INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )`,
  `CREATE TABLE IF NOT EXISTS payment_issuers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1
    )`,
  `CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  email TEXT,
  role TEXT NOT NULL DEFAULT 'user',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
)`,
  `CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      parent_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      color TEXT NOT NULL DEFAULT '#6366f1',
      icon TEXT NOT NULL DEFAULT '💰',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )`,
  `CREATE TABLE IF NOT EXISTS dollar_rates (
      date TEXT PRIMARY KEY,
      blue_buy REAL NOT NULL,
      blue_sell REAL NOT NULL,
      blue_avg REAL NOT NULL,
      fetched_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )`,
  `CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES users(id),
      visibility TEXT NOT NULL DEFAULT 'private',
      date TEXT NOT NULL,
      description TEXT NOT NULL,
      amount_ars REAL NOT NULL,
      amount_usd REAL,
      category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      subcategory_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      source TEXT NOT NULL DEFAULT 'manual',
      merchant TEXT,
      raw_text TEXT,
      is_duplicate INTEGER NOT NULL DEFAULT 0,
      duplicate_of INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
      dedup_hash TEXT,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      approval_status TEXT NOT NULL DEFAULT 'aprobada'
        CHECK (approval_status IN ('aprobada','pendiente','rechazada')),
      hold_reason TEXT,
      batch_id INTEGER REFERENCES load_batches(id)
    , payment_method_id INTEGER REFERENCES payment_methods(id), budget_plan_id INTEGER REFERENCES budget_plans(id), is_recurring INTEGER NOT NULL DEFAULT 0, recurring_source_id INTEGER, period TEXT, reference TEXT, origin_currency TEXT DEFAULT 'ARS', numero_cuota_documento INTEGER, settlement_status TEXT NOT NULL DEFAULT 'pagado' CHECK (settlement_status IN ('pagado','reservado','descartado')), recurring_rule_id INTEGER REFERENCES recurring_rules(id), recurring_period TEXT CHECK (recurring_period IS NULL OR (recurring_period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' AND substr(recurring_period, 6, 2) BETWEEN '01' AND '12')))`,
  `CREATE TABLE IF NOT EXISTS budgets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES users(id),
      visibility TEXT NOT NULL DEFAULT 'shared',
      category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
      year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      amount_ars REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), budget_plan_id INTEGER REFERENCES budget_plans(id),
      UNIQUE(owner_id, category_id, year, month)
    )`,
  `CREATE TABLE IF NOT EXISTS correction_examples (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      raw_text TEXT NOT NULL,
      original_category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      corrected_category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      merchant TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )`,
  `CREATE TABLE IF NOT EXISTS reference_patterns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      norm_desc TEXT NOT NULL,
      reference TEXT NOT NULL,
      amount_ars REAL,
      use_count INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      last_used_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )`,
  `CREATE TABLE IF NOT EXISTS payment_methods (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK(type IN ('efectivo','credito','debito','prestamo')),
      network TEXT CHECK(network IS NULL OR network IN ('visa','master','otros')),
      issuer TEXT,
      issuer_id INTEGER REFERENCES payment_issuers(id),
      issuer_norm TEXT,
      last4 TEXT,
      is_default INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )`,
  `CREATE TABLE IF NOT EXISTS suggestion_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      window_months INTEGER NOT NULL,
      window_from TEXT NOT NULL,
      window_to TEXT NOT NULL,
      scanned INTEGER NOT NULL DEFAULT 0,
      created_reclasificacion INTEGER NOT NULL DEFAULT 0,
      created_duplicado INTEGER NOT NULL DEFAULT 0,
      llm_calls INTEGER NOT NULL DEFAULT 0,
      started_at TEXT,
      finished_at TEXT
    )`,
  `CREATE TABLE IF NOT EXISTS suggestions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK(type IN ('reclasificacion','duplicado')),
      status TEXT NOT NULL DEFAULT 'pendiente'
        CHECK(status IN ('pendiente','aprobada','descartada','aplicada')),
      transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
      related_transaction_id INTEGER REFERENCES transactions(id) ON DELETE CASCADE,
      dedupe_key TEXT NOT NULL,
      payload TEXT NOT NULL,
      run_id INTEGER REFERENCES suggestion_runs(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      resolved_at TEXT
    )`,
  `CREATE TABLE IF NOT EXISTS incomes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES users(id),
      visibility TEXT NOT NULL DEFAULT 'private',
      date TEXT NOT NULL,
      description TEXT NOT NULL,
      amount_ars REAL NOT NULL,
      amount_usd REAL,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    , month_key TEXT, name TEXT, budget_plan_id INTEGER REFERENCES budget_plans(id), sort_order INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS card_monthly_status (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_method_id INTEGER NOT NULL REFERENCES payment_methods(id),
      owner_id INTEGER NOT NULL REFERENCES users(id),
      year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      total_ars REAL NOT NULL DEFAULT 0,
      paid_ars REAL NOT NULL DEFAULT 0,
      is_paid INTEGER NOT NULL DEFAULT 0,
      paid_date TEXT, reconciled_at TEXT, statement_total_ars REAL, reconciled_by INTEGER REFERENCES users(id),
      UNIQUE(payment_method_id, year, month)
    )`,
  `CREATE TABLE IF NOT EXISTS budget_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    , type TEXT NOT NULL DEFAULT 'recurrente', start_date TEXT, end_date TEXT)`,
  `CREATE TABLE IF NOT EXISTS budget_members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      budget_plan_id INTEGER NOT NULL REFERENCES budget_plans(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      is_default INTEGER NOT NULL DEFAULT 0,
      role TEXT NOT NULL DEFAULT 'member',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), is_savings INTEGER NOT NULL DEFAULT 0,
      UNIQUE(budget_plan_id, user_id)
    )`,
  `CREATE TABLE IF NOT EXISTS fund_invitations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  budget_plan_id INTEGER NOT NULL REFERENCES budget_plans(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin','member')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','accepted','rejected','revoked','expired')),
  invited_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decided_at TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  invitee_email TEXT NOT NULL
    CHECK (
      invitee_email = lower(trim(invitee_email))
      AND length(invitee_email) BETWEEN 6 AND 254
      AND instr(invitee_email, '@') > 1
      AND instr(invitee_email, '@') < length(invitee_email))
)`,
  `CREATE TABLE IF NOT EXISTS fund_contributions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      budget_plan_id INTEGER NOT NULL REFERENCES budget_plans(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_by INTEGER NOT NULL REFERENCES users(id),
      amount_ars REAL NOT NULL,
      date TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )`,
  `CREATE TABLE IF NOT EXISTS income_allocations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      budget_plan_id INTEGER NOT NULL REFERENCES budget_plans(id) ON DELETE CASCADE,
      kind TEXT NOT NULL DEFAULT 'amount' CHECK(kind IN ('amount','percent')),
      amount_ars REAL NOT NULL,
      month_key TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )`,
  `CREATE TABLE IF NOT EXISTS recurring_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  budget_plan_id INTEGER REFERENCES budget_plans(id),
  description TEXT NOT NULL CHECK (length(trim(description)) > 0),
  amount REAL NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'ARS' CHECK (currency IN ('ARS','USD')),
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  from_period TEXT NOT NULL CHECK (from_period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' AND substr(from_period, 6, 2) BETWEEN '01' AND '12'),
  until_period TEXT NOT NULL CHECK (until_period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' AND substr(until_period, 6, 2) BETWEEN '01' AND '12'),
  status TEXT NOT NULL DEFAULT 'activa' CHECK (status IN ('activa','pausada','cerrada')),
  replaces_rule_id INTEGER REFERENCES recurring_rules(id),
  source_transaction_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (status <> 'activa' OR from_period <= until_period)
)`,
  `CREATE INDEX IF NOT EXISTS idx_load_batches_owner ON load_batches(owner_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_date       ON transactions(date)`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_owner      ON transactions(owner_id)`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_category   ON transactions(category_id)`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_dedup      ON transactions(dedup_hash)`,
  `CREATE INDEX IF NOT EXISTS idx_budget_members_user ON budget_members(user_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_fund_inv_pending_email
  ON fund_invitations(budget_plan_id, invitee_email) WHERE status = 'pending' AND invitee_email IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_fund_inv_email ON fund_invitations(invitee_email, status) WHERE invitee_email IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_fund_inv_inviter ON fund_invitations(invited_by, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_contrib_plan ON fund_contributions(budget_plan_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_alloc_user_plan_period
      ON income_allocations(user_id, budget_plan_id, IFNULL(month_key,''))`,
  `CREATE INDEX IF NOT EXISTS idx_alloc_plan ON income_allocations(budget_plan_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_budgets_plan_cat_period
        ON budgets(budget_plan_id, category_id, IFNULL(year,0), IFNULL(month,0))
        WHERE budget_plan_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_period ON transactions(period)`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_pending
      ON transactions(owner_id, date) WHERE approval_status = 'pendiente'`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_batch ON transactions(batch_id)`,
  `CREATE INDEX IF NOT EXISTS idx_recurring_rules_owner ON recurring_rules(owner_id)`,
  `CREATE INDEX IF NOT EXISTS idx_recurring_rules_plan  ON recurring_rules(budget_plan_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_recurring_rule_period
     ON transactions(recurring_rule_id, recurring_period) WHERE recurring_rule_id IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_recurring_rules_source
     ON recurring_rules(source_transaction_id)
     WHERE source_transaction_id IS NOT NULL AND status IN ('activa','pausada')`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(lower(email)) WHERE email IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_refpat_owner_norm ON reference_patterns(owner_id, norm_desc)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_suggestions_dedupe_pending
             ON suggestions(dedupe_key) WHERE status = 'pendiente'`,
  `CREATE INDEX IF NOT EXISTS idx_suggestions_owner_status ON suggestions(owner_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_suggestions_tx ON suggestions(transaction_id)`,
  `CREATE INDEX IF NOT EXISTS idx_suggestion_runs_owner ON suggestion_runs(owner_id, started_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_pm_unico_activo ON payment_methods(user_id, type, COALESCE(network,''), COALESCE(issuer_id,0), CASE WHEN issuer_id IS NULL THEN issuer_norm ELSE '' END) WHERE is_active = 1`,
  `CREATE TRIGGER IF NOT EXISTS trg_tx_settlement_ins_v1
BEFORE INSERT ON transactions
WHEN NEW.settlement_status <> 'pagado' AND (
      NEW.approval_status <> 'aprobada' OR NEW.is_duplicate <> 0
      OR NEW.hold_reason IS NOT NULL OR NEW.batch_id IS NOT NULL
      OR NEW.dedup_hash IS NOT NULL OR NEW.payment_method_id IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'settlement_invariant: un gasto no pagado va aprobado, sin duplicado, sin motivo, sin lote, sin hash y sin metodo');
END`,
  `CREATE TRIGGER IF NOT EXISTS trg_tx_settlement_upd_v1
BEFORE UPDATE ON transactions
WHEN NEW.settlement_status <> 'pagado' AND (
      NEW.approval_status <> 'aprobada' OR NEW.is_duplicate <> 0
      OR NEW.hold_reason IS NOT NULL OR NEW.batch_id IS NOT NULL
      OR NEW.dedup_hash IS NOT NULL OR NEW.payment_method_id IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'settlement_invariant: un gasto no pagado va aprobado, sin duplicado, sin motivo, sin lote, sin hash y sin metodo');
END`,
  `CREATE TRIGGER IF NOT EXISTS trg_tx_recurring_pair_ins_v1
BEFORE INSERT ON transactions
WHEN (NEW.recurring_rule_id IS NULL) <> (NEW.recurring_period IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'recurring_pair: recurring_rule_id y recurring_period van juntos');
END`,
  `CREATE TRIGGER IF NOT EXISTS trg_tx_recurring_pair_upd_v1
BEFORE UPDATE ON transactions
WHEN (NEW.recurring_rule_id IS NULL) <> (NEW.recurring_period IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'recurring_pair: recurring_rule_id y recurring_period van juntos');
END`,
  `CREATE TRIGGER IF NOT EXISTS trg_tx_no_reservado_ins_v2
BEFORE INSERT ON transactions WHEN NEW.settlement_status = 'reservado'
BEGIN SELECT RAISE(ABORT, 'reservado_deprecado: Reservado es un metodo (payment_method_id NULL), no un estado'); END`,
  `CREATE TRIGGER IF NOT EXISTS trg_tx_no_reservado_upd_v2
BEFORE UPDATE OF settlement_status ON transactions
WHEN NEW.settlement_status = 'reservado' AND OLD.settlement_status <> 'reservado'
BEGIN SELECT RAISE(ABORT, 'reservado_deprecado: Reservado es un metodo (payment_method_id NULL), no un estado'); END`,
];

export function runMigrations() {
  db.transaction(() => {
    for (const ddl of SCHEMA) db.exec(ddl);
  })();
  console.log('✓ Esquema listo');
}
