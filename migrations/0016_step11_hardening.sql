-- 0016_step11_hardening.sql
-- Hardening for Step 11: double opt-in status subscribers, unsubscribe timestamp,
-- and HMAC-SHA256 phone hash tracking.

ALTER TABLE sika.status_subscribers
  ADD COLUMN IF NOT EXISTS confirm_token_hash text,
  ADD COLUMN IF NOT EXISTS unsubscribed_at timestamptz;

ALTER TABLE sika.status_subscribers
  ALTER COLUMN verified SET DEFAULT false;

ALTER TABLE sika.blocklist_entries
  ADD COLUMN IF NOT EXISTS hash_algo text NOT NULL DEFAULT 'hmac_sha256';
