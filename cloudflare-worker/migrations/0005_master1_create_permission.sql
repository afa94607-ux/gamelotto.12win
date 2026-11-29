-- Lottery12KH — Additive Master 1 Direct Master 2 Creation Permission
-- Safe & additive: existing Master 1 accounts default to can_create_master2 = 1; Admin can toggle per Master 1.
-- Rollback: column is nullable/defaulted and ignored by prior code.

ALTER TABLE masters ADD COLUMN can_create_master2 INTEGER NOT NULL DEFAULT 1;
