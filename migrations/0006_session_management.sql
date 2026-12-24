-- =============================================================================
--  0006_session_management.sql — Session metadata, idle expiry, and refresh grace
-- =============================================================================

BEGIN;
SET search_path TO sika, public;

ALTER TABLE sessions
  ADD COLUMN IF NOT EXISTS last_active_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS idle_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS session_kind text NOT NULL DEFAULT 'web',
  ADD COLUMN IF NOT EXISTS device_name text,
  ADD COLUMN IF NOT EXISTS platform text,
  ADD COLUMN IF NOT EXISTS location_approx text,
  ADD COLUMN IF NOT EXISTS rotated_at timestamptz,
  ADD COLUMN IF NOT EXISTS replaced_by_session_id uuid REFERENCES sessions(id);

UPDATE sessions
SET idle_expires_at = expires_at
WHERE idle_expires_at IS NULL;

ALTER TABLE organization_members
  ADD COLUMN IF NOT EXISTS removed_at timestamptz;

COMMIT;
