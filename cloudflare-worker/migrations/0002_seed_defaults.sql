-- Lottery12KH — Default Platform Settings & Baseline Round State
-- Uses INSERT OR IGNORE so existing production data is never overwritten.

INSERT OR IGNORE INTO platform_settings (
  id,
  round_duration_seconds,
  betting_lockout_seconds,
  is_round_paused,
  min_bet_riel,
  max_bet_riel,
  animal_odds,
  color_odds,
  size_parity_odds,
  maintenance_mode,
  session_timeout_minutes
) VALUES (1, 180, 10, 0, 1000, 5000000, 11, 2.95, 1.95, 0, 480);

INSERT OR IGNORE INTO round_state (
  id,
  current_round_index,
  current_round_time,
  forced_winning_number,
  updated_at
) VALUES (1, 284, '16:22', NULL, 0);
