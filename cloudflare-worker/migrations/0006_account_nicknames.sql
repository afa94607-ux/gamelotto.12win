-- Lottery12KH — Additive Account Nicknames Migration
-- Safe & additive: adds nullable nickname column to masters and players.
-- Existing accounts keep nickname = NULL and fall back to username in UI.

ALTER TABLE masters ADD COLUMN nickname TEXT;
ALTER TABLE players ADD COLUMN nickname TEXT;
