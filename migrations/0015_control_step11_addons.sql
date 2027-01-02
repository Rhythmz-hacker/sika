-- 0015_control_step11_addons.sql
-- Step 11 Add-ons: Customer 360, Merchant Self-Service Centre, Regulatory Reporting Pack,
-- Public Status Page, and Merchant Health Score.

-- A & B: Support Tickets, Messages, Calls, Risk Notes, Help Articles
CREATE TABLE IF NOT EXISTS sika.support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_number text NOT NULL UNIQUE,
  organization_id uuid REFERENCES sika.organizations(id) ON DELETE SET NULL,
  customer_phone_e164 text,
  payment_id uuid REFERENCES sika.payments(id) ON DELETE SET NULL,
  category text NOT NULL DEFAULT 'other'
    CHECK (category IN ('payment_failed', 'refund', 'dispute', 'payout_delay', 'complaint', 'other')),
  subject text NOT NULL,
  description text NOT NULL,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'in_progress', 'waiting_merchant', 'resolved', 'closed')),
  priority text NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  sla_due_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  resolved_at timestamptz,
  rating smallint CHECK (rating IS NULL OR (rating BETWEEN 1 AND 5)),
  rating_comment text,
  created_by_user_id uuid REFERENCES sika.users(id) ON DELETE SET NULL,
  assigned_to_user_id uuid REFERENCES sika.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS support_tickets_org_idx ON sika.support_tickets (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS support_tickets_phone_idx ON sika.support_tickets (customer_phone_e164, created_at DESC);

CREATE TABLE IF NOT EXISTS sika.support_ticket_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES sika.support_tickets(id) ON DELETE CASCADE,
  sender_type text NOT NULL CHECK (sender_type IN ('merchant', 'staff', 'system')),
  sender_user_id uuid REFERENCES sika.users(id) ON DELETE SET NULL,
  body text NOT NULL,
  attachment_key text,
  attachment_name text,
  internal_only boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS support_ticket_msgs_idx ON sika.support_ticket_messages (ticket_id, created_at ASC);

CREATE TABLE IF NOT EXISTS sika.customer_call_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_phone_e164 text NOT NULL,
  organization_id uuid REFERENCES sika.organizations(id) ON DELETE SET NULL,
  payment_id uuid REFERENCES sika.payments(id) ON DELETE SET NULL,
  ticket_id uuid REFERENCES sika.support_tickets(id) ON DELETE SET NULL,
  staff_user_id uuid NOT NULL REFERENCES sika.users(id),
  outcome text NOT NULL,
  summary text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS customer_call_logs_phone_idx ON sika.customer_call_logs (customer_phone_e164, created_at DESC);

CREATE TABLE IF NOT EXISTS sika.customer_risk_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_phone_e164 text NOT NULL,
  staff_user_id uuid NOT NULL REFERENCES sika.users(id),
  note text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS customer_risk_notes_phone_idx ON sika.customer_risk_notes (customer_phone_e164, created_at DESC);

CREATE TABLE IF NOT EXISTS sika.help_articles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  context_key text NOT NULL DEFAULT 'general',
  title text NOT NULL,
  summary text NOT NULL,
  body text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO sika.help_articles (slug, context_key, title, summary, body) VALUES
  ('momo-prompt-timeout', 'payments', 'Why did a Mobile Money payment time out?', 'Customer did not confirm the USSD/app PIN prompt within 3 minutes.', 'Ask the customer to check their MoMo approvals menu (*170# on MTN, *110# on Telecel, *110# on AT) or retry with an active wallet balance.'),
  ('customer-debited-not-credited', 'payments', 'Customer says money was deducted but payment shows pending/failed', 'How Sika handles late provider confirmations and automatic reversals.', 'Check the payment reference in Payments. Sika automatically queries the provider and either settles a late confirmation or the telco reverses an uncompleted debit within 24 hours. You can also open a ticket with the payment reference.'),
  ('payout-settlement-stages', 'payouts', 'How payout stages and timelines work', 'Scheduled -> Approved -> Sent -> Received.', 'Standard payouts settle after the new-merchant hold period and any required dual-approval above threshold. Bank/MoMo transfers typically arrive within minutes once Sent, or within 1 business day for interbank.'),
  ('dispute-evidence-guide', 'payments', 'How to respond to a customer dispute', 'Upload delivery proof, receipt, or chat confirmation.', 'Open the payment detail page, select Raise Dispute / Upload Evidence, and attach PDF/JPG/PNG proof before the response deadline.'),
  ('webhook-signature-verify', 'developers', 'Verifying Sika-Signature on webhooks', 'Verify HMAC-SHA256 over timestamp + "." + rawBody.', 'Read the raw request body, extract t and v1 from Sika-Signature, and compare with timingSafeEqual.')
ON CONFLICT (slug) DO NOTHING;

-- C: Regulatory Reporting Pack (BoG / FIC)
CREATE TABLE IF NOT EXISTS sika.regulatory_report_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  regulator text NOT NULL CHECK (regulator IN ('BoG', 'FIC')),
  frequency text NOT NULL DEFAULT 'monthly' CHECK (frequency IN ('monthly', 'quarterly')),
  fields_config jsonb NOT NULL DEFAULT '[]'::jsonb,
  layout_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  due_day_of_month integer NOT NULL DEFAULT 10,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO sika.regulatory_report_templates (code, name, regulator, frequency, fields_config, layout_config, due_day_of_month) VALUES
  (
    'bog_monthly_psp_return',
    'BoG Monthly Payment Service Provider Return',
    'BoG',
    'monthly',
    '["channel_breakdown", "network_breakdown", "category_breakdown", "region_breakdown", "active_merchants", "success_vs_failed", "fraud_cases_and_losses", "complaints_sla"]'::jsonb,
    '{"formats": ["csv", "xlsx", "pdf"], "currency": "GHS", "timezone": "Africa/Accra"}'::jsonb,
    10
  ),
  (
    'fic_monthly_str_register',
    'FIC Monthly Suspicious Transaction Register (STR)',
    'FIC',
    'monthly',
    '["str_register", "aml_cases_summary", "high_risk_alerts"]'::jsonb,
    '{"formats": ["csv", "pdf"], "restricted_to": "compliance_officer"}'::jsonb,
    7
  )
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS sika.regulatory_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES sika.regulatory_report_templates(id) ON DELETE RESTRICT,
  period_month text NOT NULL,
  status text NOT NULL DEFAULT 'prepared'
    CHECK (status IN ('prepared', 'reviewed', 'approved', 'submitted')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  prepared_by uuid REFERENCES sika.users(id),
  prepared_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid REFERENCES sika.users(id),
  reviewed_at timestamptz,
  approved_by uuid REFERENCES sika.users(id),
  approved_at timestamptz,
  submitted_by uuid REFERENCES sika.users(id),
  submitted_at timestamptz,
  submission_reference text,
  file_key text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS regulatory_reports_period_idx ON sika.regulatory_reports (period_month DESC, created_at DESC);

-- D: Public Status Page
CREATE TABLE IF NOT EXISTS sika.status_thresholds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  component_code text NOT NULL UNIQUE,
  display_name text NOT NULL,
  degraded_success_pct numeric(5,2) NOT NULL DEFAULT 95.00,
  down_success_pct numeric(5,2) NOT NULL DEFAULT 75.00,
  degraded_latency_ms integer NOT NULL DEFAULT 4000,
  down_latency_ms integer NOT NULL DEFAULT 10000,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO sika.status_thresholds (component_code, display_name) VALUES
  ('mtn_momo', 'MTN Mobile Money'),
  ('telecel_cash', 'Telecel Cash'),
  ('at_money', 'AT Money'),
  ('cards', 'Visa & Mastercard'),
  ('payouts', 'Merchant Payouts')
ON CONFLICT (component_code) DO NOTHING;

CREATE TABLE IF NOT EXISTS sika.status_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  component_code text NOT NULL,
  kind text NOT NULL DEFAULT 'incident' CHECK (kind IN ('incident', 'maintenance')),
  severity text NOT NULL DEFAULT 'minor' CHECK (severity IN ('minor', 'major', 'critical')),
  status text NOT NULL DEFAULT 'investigating'
    CHECK (status IN ('investigating', 'identified', 'monitoring', 'resolved', 'scheduled', 'completed')),
  message text NOT NULL,
  scheduled_for timestamptz,
  resolved_at timestamptz,
  created_by uuid REFERENCES sika.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sika.status_subscribers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  verified boolean NOT NULL DEFAULT true,
  unsubscribe_token text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sika.status_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  component_code text NOT NULL,
  day date NOT NULL,
  status text NOT NULL CHECK (status IN ('operational', 'degraded', 'down')),
  success_rate_pct numeric(5,2) NOT NULL DEFAULT 100.00,
  avg_latency_ms integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (component_code, day)
);

-- E: Merchant Health Score
CREATE TABLE IF NOT EXISTS sika.merchant_health_config (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  amber_threshold integer NOT NULL DEFAULT 70 CHECK (amber_threshold BETWEEN 1 AND 99),
  red_threshold integer NOT NULL DEFAULT 45 CHECK (red_threshold BETWEEN 0 AND 98),
  updated_by uuid REFERENCES sika.users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO sika.merchant_health_config (id, amber_threshold, red_threshold)
VALUES (1, 70, 45)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS sika.merchant_health_scores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES sika.organizations(id) ON DELETE CASCADE,
  score integer NOT NULL CHECK (score BETWEEN 0 AND 100),
  band text NOT NULL CHECK (band IN ('healthy', 'amber', 'red')),
  top_reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  suggested_actions jsonb NOT NULL DEFAULT '[]'::jsonb,
  calculated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS merchant_health_org_idx ON sika.merchant_health_scores (organization_id, calculated_at DESC);

GRANT SELECT, INSERT, UPDATE ON
  sika.support_tickets,
  sika.support_ticket_messages,
  sika.customer_call_logs,
  sika.customer_risk_notes,
  sika.help_articles,
  sika.regulatory_report_templates,
  sika.regulatory_reports,
  sika.status_thresholds,
  sika.status_incidents,
  sika.status_subscribers,
  sika.status_snapshots,
  sika.merchant_health_config,
  sika.merchant_health_scores
TO sika_app;
