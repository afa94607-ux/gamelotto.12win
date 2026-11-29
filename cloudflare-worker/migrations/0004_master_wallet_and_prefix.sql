-- Lottery12KH — Additive Master Wallet Funding, Immutable Username Prefix, and Credential Flags
-- Safe & additive: preserves all existing accounts, balances, bets, transactions, and results.
-- Rollback plan:
--   DROP TABLE IF EXISTS wallet_ledger;
--   (Additive columns on masters/players/master_requests are nullable/defaulted and ignored by prior code.)

ALTER TABLE masters ADD COLUMN balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0);
ALTER TABLE masters ADD COLUMN username_prefix TEXT;
ALTER TABLE masters ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;

ALTER TABLE players ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;

ALTER TABLE master_requests ADD COLUMN initial_password_hash TEXT;

CREATE TABLE IF NOT EXISTS wallet_ledger (
  id TEXT PRIMARY KEY,
  reference_id TEXT NOT NULL UNIQUE,
  transfer_kind TEXT NOT NULL CHECK (
    transfer_kind IN (
      'admin_fund_master',
      'admin_withdraw_master',
      'master1_fund_master2',
      'master1_withdraw_master2',
      'master_fund_player',
      'master_withdraw_player'
    )
  ),
  operator_id TEXT NOT NULL,
  operator_username TEXT NOT NULL,
  operator_role TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('ADMIN_TREASURY', 'MASTER', 'PLAYER')),
  source_id TEXT NOT NULL,
  source_username TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('MASTER', 'PLAYER', 'ADMIN_TREASURY')),
  target_id TEXT NOT NULL,
  target_username TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  source_balance_before INTEGER,
  source_balance_after INTEGER,
  target_balance_before INTEGER,
  target_balance_after INTEGER,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'completed',
  timestamp INTEGER NOT NULL,
  date_string TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wallet_ledger_source ON wallet_ledger(source_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_ledger_target ON wallet_ledger(target_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_ledger_ts ON wallet_ledger(timestamp DESC);
