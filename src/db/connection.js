import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';
import { assertNotProdInTests } from '../config/env.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
let _db = null;
function openDb() {
  if (_db) return _db;
  const dbPath = path.resolve(__dirname, '../../', process.env.DB_PATH || './data/budget.db');
  assertNotProdInTests(dbPath);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  _db = new Database(dbPath);
  _db.pragma('journal_mode = WAL');
  _db.pragma('foreign_keys = ON');
  _db.pragma('synchronous = NORMAL');
  return _db;
}
const db = new Proxy(
  {},
  {
    get(_t, prop) {
      const real = openDb();
      const val = real[prop];
      return typeof val === 'function' ? val.bind(real) : val;
    },
    set(_t, prop, value) {
      openDb()[prop] = value;
      return true;
    },
  },
);
export default db;
