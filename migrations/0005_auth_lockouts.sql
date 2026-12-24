-- =============================================================================
--  0005_auth_lockouts.sql
--  Persist password lockout and separate wallet PIN lockout in sika.users
--  so a Redis restart never resets account or PIN lockouts.
-- =============================================================================

BEGIN;

ALTER TABLE sika.users
  ADD COLUMN IF NOT EXISTS locked_until     timestamptz,
  ADD COLUMN IF NOT EXISTS failed_pin_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pin_locked_until timestamptz;

COMMIT;
