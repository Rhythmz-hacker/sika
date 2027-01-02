-- Migration 0011: Staff/PIN/Pricing/Privacy/Money-related Feature Flag hardening

ALTER TABLE sika.users
  ADD COLUMN IF NOT EXISTS pin_reset_required boolean NOT NULL DEFAULT false;

ALTER TABLE sika.platform_settings
  ADD COLUMN IF NOT EXISTS money_related boolean NOT NULL DEFAULT false;

UPDATE sika.platform_settings
SET money_related = true
WHERE key = 'CONSUMER_WALLET_LIVE_ENABLED';

INSERT INTO sika.platform_settings (key, value_json, money_related) VALUES
  ('PAYOUTS_AUTO_RELEASE_ENABLED', '{"enabled": false}'::jsonb, true),
  ('FINANCIAL_RECORD_RETENTION_YEARS', '{"years": 7}'::jsonb, false)
ON CONFLICT (key) DO UPDATE SET money_related = EXCLUDED.money_related;

CREATE TABLE IF NOT EXISTS sika.pricing_change_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pricing_rule_id uuid NOT NULL REFERENCES sika.pricing_rules(id),
  percent_bps     integer NOT NULL,
  fixed_minor     bigint NOT NULL,
  min_minor       bigint NOT NULL,
  cap_minor       bigint,
  reason          text NOT NULL,
  requested_by    uuid NOT NULL REFERENCES sika.users(id),
  approved_by     uuid REFERENCES sika.users(id),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decision_reason text,
  decided_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (approved_by IS NULL OR approved_by <> requested_by)
);

GRANT SELECT, INSERT, UPDATE ON sika.pricing_change_requests TO sika_app;
