-- Lottery12KH — Initial D1 / SQLite Schema
-- Preserves all integer Riel balances, foreign keys, uniqueness constraints, and indexes.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '—',
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  bets_count_7d INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_login TEXT,
  session_version INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_players_status ON players(status);

CREATE TABLE IF NOT EXISTS admins (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('super_admin', 'operations_admin', 'finance_auditor')),
  permissions_json TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at TEXT NOT NULL,
  last_login TEXT,
  session_version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  csrf_token TEXT NOT NULL,
  account_id TEXT NOT NULL,
  username TEXT NOT NULL,
  role TEXT NOT NULL,
  session_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  ip TEXT NOT NULL DEFAULT '127.0.0.1',
  user_agent TEXT NOT NULL DEFAULT 'Browser'
);

CREATE INDEX IF NOT EXISTS idx_sessions_account ON sessions(account_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS lottery_history (
  round_id TEXT PRIMARY KEY,
  round_index INTEGER NOT NULL UNIQUE,
  time TEXT NOT NULL,
  number INTEGER NOT NULL CHECK (number BETWEEN 1 AND 12),
  animal TEXT NOT NULL,
  color TEXT NOT NULL CHECK (color IN ('red', 'green', 'blue')),
  size TEXT NOT NULL CHECK (size IN ('small', 'big')),
  parity TEXT NOT NULL CHECK (parity IN ('odd', 'even')),
  timestamp INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_lottery_history_ts ON lottery_history(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_lottery_history_round_idx ON lottery_history(round_index DESC);

CREATE TABLE IF NOT EXISTS bet_records (
  id TEXT PRIMARY KEY,
  player_id TEXT REFERENCES players(id) ON DELETE SET NULL,
  username TEXT,
  round_id TEXT NOT NULL,
  time TEXT NOT NULL,
  bets_json TEXT NOT NULL,
  total_stake INTEGER NOT NULL CHECK (total_stake > 0),
  total_potential_payout INTEGER NOT NULL DEFAULT 0,
  total_payout INTEGER NOT NULL DEFAULT 0,
  net_profit INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('won', 'lost', 'pending', 'refunded', 'voided')),
  placed_timestamp INTEGER NOT NULL,
  accepted_odds REAL,
  result_number INTEGER,
  settled_at TEXT,
  settled_timestamp INTEGER,
  void_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_bet_records_player_ts ON bet_records(player_id, placed_timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_bet_records_round_status ON bet_records(round_id, status);
CREATE INDEX IF NOT EXISTS idx_bet_records_status ON bet_records(status);
CREATE INDEX IF NOT EXISTS idx_bet_records_placed_ts ON bet_records(placed_timestamp DESC);

CREATE TABLE IF NOT EXISTS bet_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bet_record_id TEXT NOT NULL REFERENCES bet_records(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  label TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  odds REAL NOT NULL,
  potential_win INTEGER NOT NULL DEFAULT 0,
  won INTEGER NOT NULL DEFAULT 0,
  payout INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_bet_items_record ON bet_items(bet_record_id);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  player_id TEXT REFERENCES players(id) ON DELETE SET NULL,
  admin_id TEXT REFERENCES admins(id) ON DELETE SET NULL,
  admin_username TEXT,
  reference_id TEXT UNIQUE,
  user_name TEXT NOT NULL,
  user_phone TEXT NOT NULL DEFAULT '—',
  type TEXT NOT NULL CHECK (type IN ('deposit', 'withdrawal', 'adjustment')),
  amount INTEGER NOT NULL CHECK (amount >= 0),
  method TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  timestamp INTEGER NOT NULL,
  time_string TEXT NOT NULL,
  date_string TEXT,
  note TEXT
);

CREATE INDEX IF NOT EXISTS idx_transactions_player_ts ON transactions(player_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_status ON transactions(status);
CREATE INDEX IF NOT EXISTS idx_transactions_ts ON transactions(timestamp DESC);

CREATE TABLE IF NOT EXISTS platform_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  round_duration_seconds INTEGER NOT NULL DEFAULT 180,
  betting_lockout_seconds INTEGER NOT NULL DEFAULT 10,
  is_round_paused INTEGER NOT NULL DEFAULT 0,
  min_bet_riel INTEGER NOT NULL DEFAULT 1000,
  max_bet_riel INTEGER NOT NULL DEFAULT 5000000,
  animal_odds REAL NOT NULL DEFAULT 11,
  color_odds REAL NOT NULL DEFAULT 2.95,
  size_parity_odds REAL NOT NULL DEFAULT 1.95,
  maintenance_mode INTEGER NOT NULL DEFAULT 0,
  session_timeout_minutes INTEGER NOT NULL DEFAULT 480
);

CREATE TABLE IF NOT EXISTS round_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  current_round_index INTEGER NOT NULL DEFAULT 284,
  current_round_time TEXT NOT NULL DEFAULT '16:22',
  forced_winning_number INTEGER,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS settled_rounds (
  round_id TEXT PRIMARY KEY,
  result_number INTEGER NOT NULL,
  settled_at TEXT NOT NULL,
  settled_timestamp INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  timestamp INTEGER NOT NULL,
  time_string TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_username TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT,
  target_name TEXT,
  details TEXT NOT NULL,
  ip TEXT
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_ts ON audit_logs(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  reset_at INTEGER NOT NULL
);
