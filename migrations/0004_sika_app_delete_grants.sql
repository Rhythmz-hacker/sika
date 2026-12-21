-- =============================================================================
--  0004_sika_app_delete_grants.sql
--  Grant DELETE to sika_app ONLY on idempotency_keys and otp_challenges
--  (for expired key / consumed challenge cleanup). All other tables remain
--  SELECT, INSERT, UPDATE only.
-- =============================================================================

BEGIN;

GRANT DELETE ON TABLE sika.idempotency_keys TO sika_app;
GRANT DELETE ON TABLE sika.otp_challenges   TO sika_app;

COMMIT;
