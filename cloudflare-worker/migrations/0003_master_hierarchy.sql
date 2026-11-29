-- Lottery12KH — Additive Master 1 / Master 2 Hierarchy Migration
-- Safe & additive: preserves all existing players, admins, balances, bets, transactions, and results.
-- Rollback plan (if ever needed before production data):
--   DROP TABLE IF EXISTS master_requests;
--   DROP TABLE IF EXISTS masters;
--   (SQLite/D1 additive columns on players are nullable and ignored by older code.)

CREATE TABLE IF NOT EXISTS masters (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('MASTER_1', 'MASTER_2')),
  parent_master_id TEXT,
  created_by_id TEXT NOT NULL,
  created_by_username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at TEXT NOT NULL,
  last_login TEXT,
  session_version INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_masters_role ON masters(role);
CREATE INDEX IF NOT EXISTS idx_masters_parent ON masters(parent_master_id);
CREATE INDEX IF NOT EXISTS idx_masters_status ON masters(status);

CREATE TABLE IF NOT EXISTS master_requests (
  id TEXT PRIMARY KEY,
  requested_by_master_id TEXT NOT NULL,
  requested_by_username TEXT NOT NULL,
  target_username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_master_requests_status ON master_requests(status);

ALTER TABLE players ADD COLUMN parent_master_id TEXT;
ALTER TABLE players ADD COLUMN parent_master_role TEXT;
ALTER TABLE players ADD COLUMN created_by_id TEXT;
ALTER TABLE players ADD COLUMN created_by_role TEXT;
ALTER TABLE players ADD COLUMN created_by_username TEXT;

CREATE INDEX IF NOT EXISTS idx_players_parent_master ON players(parent_master_id);
