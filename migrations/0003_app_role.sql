-- =============================================================================
--  0003_app_role.sql — Least-privilege application role (sika_app)
--  Migrations run as the schema/table owner role (sika).
--  Application services (api, worker) connect as sika_app:
--    - Allowed: SELECT, INSERT, UPDATE on sika tables; USAGE/SELECT on sequences;
--               EXECUTE on functions.
--    - Denied:  DROP, ALTER, TRUNCATE, DELETE, CREATE in schema sika.
-- =============================================================================

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sika_app') THEN
    CREATE ROLE sika_app LOGIN PASSWORD 'sika_app_dev_password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

GRANT USAGE ON SCHEMA sika TO sika_app;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA sika TO sika_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA sika TO sika_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sika TO sika_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA sika GRANT SELECT, INSERT, UPDATE ON TABLES TO sika_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA sika GRANT USAGE, SELECT ON SEQUENCES TO sika_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA sika GRANT EXECUTE ON FUNCTIONS TO sika_app;

COMMIT;
