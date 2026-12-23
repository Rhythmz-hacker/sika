-- 0013_email_notifications.sql
-- Extends sika.notifications as the transactional outbox, adds email action tokens,
-- bounce tracking, notification preferences, and email verification/receipt flags.

ALTER TYPE sika.notify_status ADD VALUE IF NOT EXISTS 'bounced';

ALTER TABLE sika.notifications
  ADD COLUMN IF NOT EXISTS event_id text,
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS subject text,
  ADD COLUMN IF NOT EXISTS html_body text,
  ADD COLUMN IF NOT EXISTS text_body text,
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_attempts integer NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS last_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS bounced_at timestamptz,
  ADD COLUMN IF NOT EXISTS mailbox_only boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS notifications_event_template_dest_uidx
  ON sika.notifications (event_id, template, destination)
  WHERE event_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS notifications_idempotency_key_uidx
  ON sika.notifications (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS notifications_queued_next_attempt_idx
  ON sika.notifications (status, next_attempt_at)
  WHERE status = 'queued';

CREATE TABLE IF NOT EXISTS sika.email_bounces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  reason text NOT NULL,
  provider text NOT NULL,
  provider_event_id text,
  bounced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sika.email_action_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES sika.users(id) ON DELETE CASCADE,
  organization_id uuid REFERENCES sika.organizations(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('verify_email', 'password_reset', 'unsubscribe', 'security_review')),
  token_hash text NOT NULL UNIQUE,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS email_action_tokens_user_purpose_idx
  ON sika.email_action_tokens (user_id, purpose, created_at DESC);

CREATE TABLE IF NOT EXISTS sika.notification_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES sika.users(id) ON DELETE CASCADE,
  organization_id uuid REFERENCES sika.organizations(id) ON DELETE CASCADE,
  template text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS notification_prefs_user_template_uidx
  ON sika.notification_preferences (user_id, template)
  WHERE user_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS notification_prefs_org_template_uidx
  ON sika.notification_preferences (organization_id, template)
  WHERE organization_id IS NOT NULL;

ALTER TABLE sika.users
  ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;

ALTER TABLE sika.organizations
  ADD COLUMN IF NOT EXISTS send_customer_receipts boolean NOT NULL DEFAULT false;

GRANT SELECT, INSERT, UPDATE ON sika.email_bounces, sika.email_action_tokens, sika.notification_preferences TO sika_app;
GRANT SELECT, INSERT, UPDATE ON sika.notifications TO sika_app;
GRANT SELECT, UPDATE ON sika.users, sika.organizations TO sika_app;
