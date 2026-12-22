-- Migration 0010: Sika Control Steps 6-9 tables (AML, Privacy, Comms, Settings, Two-Person Feature Flags)

CREATE TABLE IF NOT EXISTS sika.aml_cases (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type      text NOT NULL,
  subject_id        uuid,
  case_type         text NOT NULL,
  summary           text NOT NULL,
  status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'review', 'filed')),
  regulator_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by        uuid REFERENCES sika.users(id),
  reviewed_by       uuid REFERENCES sika.users(id),
  filed_at          timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sika.privacy_requests (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES sika.users(id),
  request_type text NOT NULL CHECK (request_type IN ('export', 'delete')),
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'rejected')),
  due_at       timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
  completed_by uuid REFERENCES sika.users(id),
  notes        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE TABLE IF NOT EXISTS sika.communication_templates (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key        text NOT NULL,
  channel    text NOT NULL CHECK (channel IN ('sms', 'email')),
  locale     text NOT NULL DEFAULT 'en',
  subject    text,
  body       text NOT NULL,
  version    int NOT NULL DEFAULT 1,
  active     boolean NOT NULL DEFAULT true,
  updated_by uuid REFERENCES sika.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (key, channel, locale, version)
);

CREATE TABLE IF NOT EXISTS sika.announcements (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title      text NOT NULL,
  body       text NOT NULL,
  audience   text NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'merchants', 'developers', 'wallets')),
  active     boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES sika.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sika.platform_settings (
  key        text PRIMARY KEY,
  value_json jsonb NOT NULL,
  updated_by uuid REFERENCES sika.users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO sika.platform_settings (key, value_json) VALUES
  ('maintenance_mode', '{"enabled": false, "message": ""}'::jsonb),
  ('settlement_hold_days', '{"days": 1}'::jsonb),
  ('susu_grace_days', '{"days": 2}'::jsonb),
  ('payout_dual_approval_minor', '{"amountMinor": 100000}'::jsonb),
  ('CONSUMER_WALLET_LIVE_ENABLED', '{"enabled": false}'::jsonb)
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS sika.feature_flag_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  flag_key        text NOT NULL,
  target_value    boolean NOT NULL,
  reason          text NOT NULL,
  requested_by    uuid NOT NULL REFERENCES sika.users(id),
  approved_by     uuid REFERENCES sika.users(id),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decision_reason text,
  decided_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (approved_by IS NULL OR approved_by <> requested_by)
);

GRANT SELECT, INSERT, UPDATE ON
  sika.aml_cases,
  sika.privacy_requests,
  sika.communication_templates,
  sika.announcements,
  sika.platform_settings,
  sika.feature_flag_requests
TO sika_app;
