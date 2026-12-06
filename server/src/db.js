const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const dbPath = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(__dirname, '..', 'data.db');

fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS zones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS cells (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    zone_id INTEGER NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (zone_id) REFERENCES zones(id)
  );

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'treasurer', 'leader')),
    cell_id INTEGER,
    is_active INTEGER NOT NULL DEFAULT 1,
    must_change_password INTEGER NOT NULL DEFAULT 0,
    token_version INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (cell_id) REFERENCES cells(id)
  );

  CREATE TABLE IF NOT EXISTS offerings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cell_id INTEGER NOT NULL,
    submitted_by INTEGER NOT NULL,
    amount REAL NOT NULL CHECK (amount > 0),
    meeting_date TEXT NOT NULL,
    momo_transaction_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'rejected')),
    rejection_reason TEXT,
    verified_by INTEGER,
    verified_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (cell_id) REFERENCES cells(id),
    FOREIGN KEY (submitted_by) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS reimbursements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    offering_id INTEGER NOT NULL UNIQUE,
    paid_to INTEGER NOT NULL,
    amount REAL NOT NULL CHECK (amount > 0),
    paid_by INTEGER NOT NULL,
    paid_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (offering_id) REFERENCES offerings(id),
    FOREIGN KEY (paid_to) REFERENCES users(id),
    FOREIGN KEY (paid_by) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    action TEXT NOT NULL,
    details TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id)
  );
`);

// --- Idempotent migrations for databases created before Phase 4 / security hardening ---

function hasColumn(table, column) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  return cols.some((c) => c.name === column);
}

if (!hasColumn('users', 'must_change_password')) {
  db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;');
}

if (!hasColumn('users', 'token_version')) {
  db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0;');
}

if (!hasColumn('cells', 'is_active')) {
  db.exec('ALTER TABLE cells ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;');
}

// Migrate legacy offerings table if momo_transaction_id has a blanket UNIQUE constraint
const offeringsSchema = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'offerings'").get();
if (offeringsSchema && /momo_transaction_id\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(offeringsSchema.sql)) {
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN;');
  try {
    db.exec(`
      CREATE TABLE offerings_migrated (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        cell_id INTEGER NOT NULL,
        submitted_by INTEGER NOT NULL,
        amount REAL NOT NULL CHECK (amount > 0),
        meeting_date TEXT NOT NULL,
        momo_transaction_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'rejected')),
        rejection_reason TEXT,
        verified_by INTEGER,
        verified_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (cell_id) REFERENCES cells(id),
        FOREIGN KEY (submitted_by) REFERENCES users(id)
      );

      INSERT INTO offerings_migrated (
        id, cell_id, submitted_by, amount, meeting_date, momo_transaction_id,
        status, rejection_reason, verified_by, verified_at, created_at
      )
      SELECT
        id, cell_id, submitted_by, amount, meeting_date, momo_transaction_id,
        status, rejection_reason, verified_by, verified_at, created_at
      FROM offerings;

      DROP TABLE offerings;
      ALTER TABLE offerings_migrated RENAME TO offerings;
    `);
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

// Upgrade idx_offerings_active_txn to case-insensitive COLLATE NOCASE if an older case-sensitive index exists
const activeTxnIdx = db.prepare(
  "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_offerings_active_txn'"
).get();
if (activeTxnIdx && !/COLLATE\s+NOCASE/i.test(activeTxnIdx.sql || '')) {
  db.exec('DROP INDEX idx_offerings_active_txn;');
}

// Partial unique indexes
db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_leader_per_cell
    ON users(cell_id)
    WHERE role = 'leader' AND is_active = 1 AND cell_id IS NOT NULL;

  CREATE UNIQUE INDEX IF NOT EXISTS idx_offerings_active_txn
    ON offerings(momo_transaction_id COLLATE NOCASE)
    WHERE status != 'rejected';
`);

db.dbPath = dbPath;

module.exports = db;
