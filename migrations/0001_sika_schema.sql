-- =============================================================================
--  SIKA PAYMENT PLATFORM — COMPLETE DATABASE SCHEMA (PostgreSQL 15+)
-- =============================================================================
--
--  One database for the whole platform: merchant gateway, aggregator routing,
--  developer API, consumer wallet, double-entry ledger, risk, settlement,
--  reconciliation and audit.
--
--  HOW IT CONNECTS (read this first)
--  ---------------------------------
--   users ──< organization_members >── organizations ──< business_profiles / kyc
--     │                                    │
--     │ (consumer)                         ├──< api_keys, webhook_endpoints
--     └── wallets ──┐                      ├──< settlement_accounts, payouts
--                   │                      └──< payments ──< payment_attempts ──> providers
--                   │                                │            (routing_rules pick the provider)
--                   ▼                                ▼
--             ledger_accounts <── ledger_entries ──> ledger_transactions
--                   ▲   (every money movement, double-entry, always balanced)
--                   │
--   transfers, bill_payments, susu, refunds, payouts, settlements all post here
--
--   risk_assessments ──> payments / transfers        (fraud engine output)
--   reconciliation_items ──> provider_statement_lines + payment_attempts
--   audit_logs + *_status_history                    (immutable trails)
--
--  CONVENTIONS
--   * Money is BIGINT in minor units (pesewas). ₵245.00 = 24500. Never floats.
--   * Every money table carries currency (GHS today, multi-currency ready).
--   * livemode = false is test/sandbox data; it never touches real money.
--   * Primary keys are UUIDs; public references (e.g. SK-7F3K-29QD) are separate.
--   * Secrets (passwords, API secrets, Ghana Card numbers, provider keys) are
--     stored hashed or encrypted by the application; columns say which.
--   * Card numbers are NEVER stored. Only acquirer tokens + last4 (PCI scope).
--   * Short-lived counters (velocity checks, rate limits) live in Redis, not here.
-- =============================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS sika;
SET search_path TO sika, public;

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid(), digest()
CREATE EXTENSION IF NOT EXISTS citext;     -- case-insensitive emails / tags

-- -----------------------------------------------------------------------------
-- 0. HELPERS
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION forbid_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP;
END $$;

-- -----------------------------------------------------------------------------
-- 1. ENUM TYPES
-- -----------------------------------------------------------------------------

CREATE TYPE user_status          AS ENUM ('active','locked','suspended','closed');
CREATE TYPE platform_role        AS ENUM ('none','support','risk_analyst','finance','ops_admin','super_admin');
CREATE TYPE otp_purpose          AS ENUM ('login','signup','reset_password','confirm_payout','change_phone','wallet_pin_reset');
CREATE TYPE otp_channel          AS ENUM ('sms','voice','email','authenticator');

CREATE TYPE org_type             AS ENUM ('merchant','developer','reseller');
CREATE TYPE org_status           AS ENUM ('test_only','in_review','live','restricted','suspended','closed');
CREATE TYPE member_role          AS ENUM ('owner','admin','developer','finance','support','viewer');
CREATE TYPE business_type        AS ENUM ('sole_trader','partnership','limited_company','ngo_or_church','public_body');
CREATE TYPE kyc_status           AS ENUM ('not_started','pending','in_review','approved','rejected','expired');
CREATE TYPE document_type        AS ENUM ('ghana_card_front','ghana_card_back','selfie','business_registration','tin_certificate','proof_of_address','board_resolution','other');
CREATE TYPE risk_tier            AS ENUM ('new','low','medium','high');

CREATE TYPE account_kind         AS ENUM ('bank','mobile_money');
CREATE TYPE payout_frequency     AS ENUM ('daily','weekly','manual');

CREATE TYPE rail_code            AS ENUM ('mtn_momo','telecel_cash','at_money','card_visa','card_mastercard','bank_transfer','sika_wallet');
CREATE TYPE provider_kind        AS ENUM ('aggregator','telco_direct','card_acquirer','bank','internal');
CREATE TYPE circuit_state        AS ENUM ('closed','half_open','open');
CREATE TYPE route_mode           AS ENUM ('primary','fallback','split');

CREATE TYPE payment_channel      AS ENUM ('checkout','api','payment_link','invoice','ussd','qr');
CREATE TYPE payment_status       AS ENUM ('initiated','requires_action','pending','succeeded','failed','expired','reversed');
CREATE TYPE attempt_status       AS ENUM ('sent','pending','succeeded','failed','timeout','unknown');
CREATE TYPE refund_status        AS ENUM ('pending','succeeded','failed');
CREATE TYPE dispute_status       AS ENUM ('open','evidence_needed','under_review','won','lost','accepted');

CREATE TYPE ledger_owner_type    AS ENUM ('organization','wallet','platform','provider','bank_pool');
CREATE TYPE ledger_purpose       AS ENUM ('available','pending','reserve','fees_revenue','provider_clearing','pool','suspense','payout_clearing','susu_pot');
CREATE TYPE entry_direction      AS ENUM ('debit','credit');
CREATE TYPE normal_side          AS ENUM ('debit','credit');
CREATE TYPE journal_type         AS ENUM ('payment_capture','payment_reversal','refund','fee','settlement','payout','payout_return',
                                         'wallet_topup','wallet_withdrawal','p2p_transfer','bill_payment','susu_contribution','susu_payout',
                                         'adjustment','chargeback');

CREATE TYPE wallet_status        AS ENUM ('active','frozen','closed');
CREATE TYPE wallet_kyc_tier      AS ENUM ('tier_0','tier_1','tier_2','tier_3');
CREATE TYPE transfer_status      AS ENUM ('initiated','pending','succeeded','failed','reversed');
CREATE TYPE request_status       AS ENUM ('open','paid','declined','expired','cancelled');
CREATE TYPE bill_category        AS ENUM ('electricity','water','tv','internet','airtime','data','school_fees','other');
CREATE TYPE susu_frequency       AS ENUM ('daily','weekly','monthly');
CREATE TYPE susu_status          AS ENUM ('forming','active','completed','cancelled');

CREATE TYPE risk_decision        AS ENUM ('approve','review','block');
CREATE TYPE case_status          AS ENUM ('open','approved','blocked','escalated');
CREATE TYPE blocklist_kind       AS ENUM ('phone','card_bin','card_fingerprint','ip','device','email','organization','wallet');

CREATE TYPE settlement_status    AS ENUM ('open','ready','paid','failed','held');
CREATE TYPE payout_status        AS ENUM ('pending','processing','paid','failed','returned');
CREATE TYPE recon_match          AS ENUM ('matched','auto_resolved','amount_mismatch','missing_internal','missing_external','duplicate','status_mismatch');
CREATE TYPE recon_resolution     AS ENUM ('none','auto','manual_fixed','written_off','escalated');

CREATE TYPE notify_channel       AS ENUM ('sms','email','push','whatsapp','webhook');
CREATE TYPE notify_status        AS ENUM ('queued','sent','delivered','failed');
CREATE TYPE webhook_status       AS ENUM ('pending','delivered','failed','gave_up');
CREATE TYPE actor_type           AS ENUM ('user','api_key','system','provider');

-- -----------------------------------------------------------------------------
-- 2. REFERENCE DATA: currencies, rails, providers
-- -----------------------------------------------------------------------------

CREATE TABLE currencies (
  code            char(3) PRIMARY KEY,                 -- ISO 4217: GHS, USD, NGN
  name            text    NOT NULL,
  minor_units     smallint NOT NULL DEFAULT 2,
  symbol          text    NOT NULL,
  active          boolean NOT NULL DEFAULT true
);

CREATE TABLE fx_rates (
  id              bigserial PRIMARY KEY,
  base_currency   char(3) NOT NULL REFERENCES currencies(code),
  quote_currency  char(3) NOT NULL REFERENCES currencies(code),
  rate            numeric(20,10) NOT NULL CHECK (rate > 0),
  source          text NOT NULL,
  effective_at    timestamptz NOT NULL,
  UNIQUE (base_currency, quote_currency, effective_at)
);

CREATE TABLE rails (
  code            rail_code PRIMARY KEY,
  display_name    text NOT NULL,                       -- 'MTN MoMo', 'Telecel Cash'
  is_card         boolean NOT NULL DEFAULT false,
  phone_prefixes  text[] NOT NULL DEFAULT '{}',        -- first guess only: numbers can be ported between networks,
                                                       -- so the telco name lookup is what confirms the network
  active          boolean NOT NULL DEFAULT true
);

CREATE TABLE providers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text UNIQUE NOT NULL,                -- 'aggregator_a', 'mtn_direct', 'network_intl'
  name            text NOT NULL,
  kind            provider_kind NOT NULL,
  adapter_class   text NOT NULL,                       -- which code adapter handles it
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE provider_credentials (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id     uuid NOT NULL REFERENCES providers(id),
  livemode        boolean NOT NULL,
  config          jsonb NOT NULL DEFAULT '{}',         -- non-secret settings (base URLs, merchant codes)
  secret_ciphertext bytea NOT NULL,                    -- encrypted by app / KMS, never plain
  kms_key_id      text NOT NULL,
  rotated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_id, livemode)
);

-- Which provider can carry which rail, and what it costs us.
CREATE TABLE provider_rails (
  provider_id     uuid NOT NULL REFERENCES providers(id),
  rail            rail_code NOT NULL REFERENCES rails(code),
  supports_collect  boolean NOT NULL DEFAULT true,
  supports_disburse boolean NOT NULL DEFAULT false,
  cost_percent_bps  integer NOT NULL DEFAULT 0,        -- 100 bps = 1%
  cost_fixed_minor  bigint  NOT NULL DEFAULT 0,
  active          boolean NOT NULL DEFAULT true,
  PRIMARY KEY (provider_id, rail)
);

-- -----------------------------------------------------------------------------
-- 3. IDENTITY: users, auth, devices
-- -----------------------------------------------------------------------------
-- One users table for everyone: merchant staff, developers, consumers, ops staff.

CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name         text NOT NULL,
  email             citext UNIQUE,
  email_verified_at timestamptz,
  phone_e164        text UNIQUE,                       -- +233244123456
  phone_verified_at timestamptz,
  password_hash     text,                              -- argon2id; null for phone-only consumers
  wallet_pin_hash   text,                              -- consumer app PIN, argon2id
  sika_tag          citext UNIQUE,                     -- @amaserwaa
  ghana_card_ciphertext bytea,                         -- encrypted Ghana Card number
  ghana_card_hash   text UNIQUE,                       -- keyed hash for duplicate detection
  preferred_language text NOT NULL DEFAULT 'en',       -- en, tw, ga, ee
  platform_role     platform_role NOT NULL DEFAULT 'none',
  status            user_status NOT NULL DEFAULT 'active',
  failed_login_count integer NOT NULL DEFAULT 0,
  last_login_at     timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (email IS NOT NULL OR phone_e164 IS NOT NULL),
  CHECK (phone_e164 IS NULL OR phone_e164 ~ '^\+[1-9][0-9]{7,14}$')
);

CREATE TABLE devices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid REFERENCES users(id) ON DELETE SET NULL,
  fingerprint_hash text NOT NULL,
  platform        text,                                -- ios, android, web
  push_token      text,
  trusted         boolean NOT NULL DEFAULT false,
  first_seen_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NOT NULL DEFAULT now(),
  last_ip         inet,
  UNIQUE (user_id, fingerprint_hash)
);

CREATE TABLE sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id       uuid REFERENCES devices(id),
  refresh_token_hash text UNIQUE NOT NULL,
  ip              inet,
  user_agent      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  revoked_at      timestamptz
);
CREATE INDEX ON sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE otp_challenges (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid REFERENCES users(id) ON DELETE CASCADE,
  destination     text NOT NULL,                       -- phone or email it was sent to
  purpose         otp_purpose NOT NULL,
  channel         otp_channel NOT NULL,
  code_hash       text NOT NULL,
  attempts        smallint NOT NULL DEFAULT 0 CHECK (attempts <= 5),
  expires_at      timestamptz NOT NULL,
  consumed_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON otp_challenges (destination, purpose, created_at DESC);

-- -----------------------------------------------------------------------------
-- 4. ORGANIZATIONS: merchants, developers, resellers (sub-aggregators)
-- -----------------------------------------------------------------------------

CREATE TABLE organizations (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  public_id         text UNIQUE NOT NULL,              -- 'MID-100482'
  type              org_type NOT NULL,
  parent_org_id     uuid REFERENCES organizations(id), -- reseller -> its sub-merchants (Phase 4)
  display_name      text NOT NULL,                     -- shown to customers at checkout
  legal_name        text,
  category          text,                              -- food_and_drink, retail, events...
  country           char(2) NOT NULL DEFAULT 'GH',
  default_currency  char(3) NOT NULL DEFAULT 'GHS' REFERENCES currencies(code),
  status            org_status NOT NULL DEFAULT 'test_only',
  risk_tier         risk_tier NOT NULL DEFAULT 'new',
  daily_limit_minor bigint,                            -- tighter for new merchants
  single_txn_limit_minor bigint,
  support_phone     text,
  support_email     citext,
  logo_url          text,
  brand_color       text,
  went_live_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON organizations (parent_org_id);
CREATE INDEX ON organizations (status);

CREATE TABLE organization_members (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            member_role NOT NULL,
  invited_by      uuid REFERENCES users(id),
  joined_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id)
);
CREATE INDEX ON organization_members (user_id);

CREATE TABLE business_profiles (
  organization_id   uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  business_type     business_type NOT NULL,
  registration_number text,                            -- required unless sole_trader
  tin               text,
  registered_address text,
  city              text,
  region            text,
  website_url       text,
  expected_monthly_volume_minor bigint,
  developer_use_case text,                             -- online_store, platform, fintech, reseller, other
  kyc_status        kyc_status NOT NULL DEFAULT 'not_started',
  kyc_reviewed_by   uuid REFERENCES users(id),
  kyc_reviewed_at   timestamptz,
  kyc_notes         text,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (business_type = 'sole_trader' OR registration_number IS NOT NULL OR kyc_status IN ('not_started','pending'))
);

CREATE TABLE kyc_documents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid REFERENCES organizations(id) ON DELETE CASCADE,
  user_id         uuid REFERENCES users(id) ON DELETE CASCADE,
  doc_type        document_type NOT NULL,
  storage_key     text NOT NULL,                       -- object storage path (encrypted bucket)
  sha256          text NOT NULL,
  status          kyc_status NOT NULL DEFAULT 'pending',
  reviewed_by     uuid REFERENCES users(id),
  reviewed_at     timestamptz,
  rejection_reason text,
  uploaded_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (organization_id IS NOT NULL OR user_id IS NOT NULL)
);

-- Result of checking a person against the national ID system or a KYC vendor.
CREATE INDEX ON kyc_documents (organization_id);
CREATE INDEX ON kyc_documents (status) WHERE status IN ('pending','in_review');

-- Team invites, before the invited person has an account.
CREATE TABLE organization_invites (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email           citext,
  phone_e164      text,
  role            member_role NOT NULL CHECK (role <> 'owner'),
  token_hash      text UNIQUE NOT NULL,
  invited_by      uuid NOT NULL REFERENCES users(id),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '7 days',
  accepted_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (email IS NOT NULL OR phone_e164 IS NOT NULL)
);

-- Proof of which terms each person accepted, when, and from where.
CREATE TABLE terms_acceptances (
  id              bigserial PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users(id),
  organization_id uuid REFERENCES organizations(id),
  document        text NOT NULL CHECK (document IN ('merchant_terms','developer_terms','wallet_terms','privacy_policy')),
  version         text NOT NULL,
  accepted_at     timestamptz NOT NULL DEFAULT now(),
  ip              inet,
  user_agent      text
);
CREATE INDEX ON terms_acceptances (user_id, document);
CREATE TRIGGER terms_acceptances_append_only BEFORE UPDATE OR DELETE ON terms_acceptances FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TABLE identity_checks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vendor          text NOT NULL,
  vendor_reference text,
  name_match_score numeric(5,2),
  face_match_score numeric(5,2),
  result          kyc_status NOT NULL,
  raw_response    jsonb,
  checked_at      timestamptz NOT NULL DEFAULT now()
);

-- Where a merchant (or consumer) gets paid out to.
CREATE TABLE settlement_accounts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind            account_kind NOT NULL,
  bank_code       text,                                -- for bank
  rail            rail_code,                           -- for mobile money
  account_number_ciphertext bytea NOT NULL,
  account_last4   text NOT NULL,
  resolved_name   text,                                -- name returned by bank / telco lookup
  name_verified   boolean NOT NULL DEFAULT false,
  is_default      boolean NOT NULL DEFAULT false,
  payout_frequency payout_frequency NOT NULL DEFAULT 'daily',
  currency        char(3) NOT NULL DEFAULT 'GHS' REFERENCES currencies(code),
  created_at      timestamptz NOT NULL DEFAULT now(),
  disabled_at     timestamptz,
  CHECK ((kind = 'bank' AND bank_code IS NOT NULL AND rail IS NULL)
      OR (kind = 'mobile_money' AND rail IN ('mtn_momo','telecel_cash','at_money')))
);
CREATE UNIQUE INDEX one_default_settlement_account
  ON settlement_accounts (organization_id) WHERE is_default AND disabled_at IS NULL;

-- -----------------------------------------------------------------------------
-- 5. DEVELOPER PLATFORM: keys, webhooks, idempotency, request logs
-- -----------------------------------------------------------------------------

CREATE TABLE api_keys (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  livemode        boolean NOT NULL,
  name            text NOT NULL DEFAULT 'Default',
  public_key      text UNIQUE NOT NULL,                -- pk_test_..., pk_live_...
  secret_prefix   text NOT NULL,                       -- 'sk_live_4f2a' for display
  secret_hash     text UNIQUE NOT NULL,                -- sha256 of full secret; secret shown once
  scopes          text[] NOT NULL DEFAULT '{payments:write,payments:read}',
  ip_allowlist    inet[],
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_used_at    timestamptz,
  revoked_at      timestamptz
);
CREATE INDEX ON api_keys (organization_id) WHERE revoked_at IS NULL;

CREATE TABLE webhook_endpoints (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  livemode        boolean NOT NULL,
  url             text NOT NULL CHECK (url ~ '^https://'),
  signing_secret_ciphertext bytea NOT NULL,            -- used for HMAC-SHA256 signatures
  event_types     text[] NOT NULL DEFAULT '{*}',
  enabled         boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Every event the platform emits (payment.succeeded, payout.paid ...).
CREATE TABLE events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid REFERENCES organizations(id),
  livemode        boolean NOT NULL,
  type            text NOT NULL,
  entity_type     text NOT NULL,
  entity_id       uuid NOT NULL,
  payload         jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON events (organization_id, created_at DESC);
CREATE INDEX ON events (entity_type, entity_id);

CREATE TABLE webhook_deliveries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id        uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  endpoint_id     uuid NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
  status          webhook_status NOT NULL DEFAULT 'pending',
  attempt_count   integer NOT NULL DEFAULT 0,
  last_http_status integer,
  last_error      text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  delivered_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, endpoint_id)
);
CREATE INDEX webhook_due ON webhook_deliveries (next_attempt_at) WHERE status IN ('pending','failed');

-- Same key + same request = same response. Prevents double charges on retries.
CREATE TABLE idempotency_keys (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  livemode        boolean NOT NULL,
  key             text NOT NULL,
  request_method  text NOT NULL,
  request_path    text NOT NULL,
  request_hash    text NOT NULL,                       -- reject same key with a different body
  locked_until    timestamptz,                         -- in-flight guard
  response_status integer,
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  PRIMARY KEY (organization_id, livemode, key)
);

CREATE TABLE api_request_logs (
  id              bigserial,
  organization_id uuid,
  api_key_id      uuid,
  livemode        boolean,
  method          text NOT NULL,
  path            text NOT NULL,
  status_code     integer NOT NULL,
  duration_ms     integer NOT NULL,
  idempotency_key text,
  request_id      text NOT NULL,
  ip              inet,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);
CREATE TABLE api_request_logs_default PARTITION OF api_request_logs DEFAULT;
CREATE INDEX ON api_request_logs (organization_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 6. PRICING: what merchants pay us
-- -----------------------------------------------------------------------------

CREATE TABLE pricing_plans (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text UNIQUE NOT NULL,                -- 'Standard', 'Reseller wholesale'
  is_default      boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pricing_rules (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id         uuid NOT NULL REFERENCES pricing_plans(id) ON DELETE CASCADE,
  rail            rail_code REFERENCES rails(code),    -- null = applies to all rails
  percent_bps     integer NOT NULL DEFAULT 0,
  fixed_minor     bigint  NOT NULL DEFAULT 0,
  cap_minor       bigint,
  min_minor       bigint  NOT NULL DEFAULT 0,
  currency        char(3) NOT NULL DEFAULT 'GHS' REFERENCES currencies(code),
  UNIQUE (plan_id, rail, currency)
);

CREATE TABLE organization_pricing (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  plan_id         uuid NOT NULL REFERENCES pricing_plans(id),
  fee_bearer      text NOT NULL DEFAULT 'merchant' CHECK (fee_bearer IN ('merchant','customer')),
  reseller_markup_bps integer NOT NULL DEFAULT 0,      -- reseller's cut on sub-merchants
  effective_from  timestamptz NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- 7. ROUTING & PROVIDER HEALTH (config-driven: aggregator -> direct, no deploy)
-- -----------------------------------------------------------------------------

CREATE TABLE routing_rules (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rail            rail_code NOT NULL REFERENCES rails(code),
  provider_id     uuid NOT NULL REFERENCES providers(id),
  mode            route_mode NOT NULL DEFAULT 'primary',
  priority        integer NOT NULL DEFAULT 100,        -- lower runs first
  traffic_percent smallint NOT NULL DEFAULT 100 CHECK (traffic_percent BETWEEN 0 AND 100),
  conditions      jsonb NOT NULL DEFAULT '{}',         -- e.g. {"max_amount_minor":500000,"org_ids":[...]}
  livemode        boolean NOT NULL DEFAULT true,
  active          boolean NOT NULL DEFAULT true,
  changed_by      uuid REFERENCES users(id),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (provider_id, rail) REFERENCES provider_rails(provider_id, rail)
);
CREATE INDEX ON routing_rules (rail, livemode, priority) WHERE active;

CREATE TABLE provider_health_snapshots (
  id              bigserial PRIMARY KEY,
  provider_id     uuid NOT NULL REFERENCES providers(id),
  rail            rail_code NOT NULL,
  window_start    timestamptz NOT NULL,
  window_end      timestamptz NOT NULL,
  attempts        integer NOT NULL,
  successes       integer NOT NULL,
  p95_latency_ms  integer,
  circuit         circuit_state NOT NULL DEFAULT 'closed',
  UNIQUE (provider_id, rail, window_start)
);

CREATE TABLE provider_incidents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id     uuid NOT NULL REFERENCES providers(id),
  rail            rail_code,
  title           text NOT NULL,
  severity        text NOT NULL CHECK (severity IN ('minor','major','critical')),
  started_at      timestamptz NOT NULL DEFAULT now(),
  resolved_at     timestamptz,
  notes           text
);

-- -----------------------------------------------------------------------------
-- 8. DOUBLE-ENTRY LEDGER (the source of truth for who owns what)
-- -----------------------------------------------------------------------------
-- Real cash sits in the pooled trust account at the partner bank.
-- This ledger says who owns each part of it. Every journal must balance.

CREATE TABLE ledger_accounts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_type      ledger_owner_type NOT NULL,
  owner_id        uuid,                                -- organizations.id / wallets.id / providers.id; null for platform
  purpose         ledger_purpose NOT NULL,
  currency        char(3) NOT NULL REFERENCES currencies(code),
  livemode        boolean NOT NULL,
  normal_balance  normal_side NOT NULL,                -- liabilities to customers are credit-normal
  allow_negative  boolean NOT NULL DEFAULT false,
  name            text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ledger_account_identity
  ON ledger_accounts (owner_type, COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid), purpose, currency, livemode);

CREATE TABLE ledger_transactions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type            journal_type NOT NULL,
  description     text NOT NULL,
  currency        char(3) NOT NULL REFERENCES currencies(code),
  livemode        boolean NOT NULL,
  source_type     text NOT NULL,                       -- 'payment', 'refund', 'transfer', 'payout' ...
  source_id       uuid NOT NULL,
  idempotency_key text UNIQUE NOT NULL,                -- e.g. 'payment:<id>:capture' -> can never post twice
  reverses_id     uuid UNIQUE REFERENCES ledger_transactions(id),  -- a journal can only be reversed once
  effective_at    timestamptz NOT NULL DEFAULT now(),
  posted_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON ledger_transactions (source_type, source_id);

CREATE TABLE ledger_entries (
  id              bigserial PRIMARY KEY,
  transaction_id  uuid NOT NULL REFERENCES ledger_transactions(id),
  account_id      uuid NOT NULL REFERENCES ledger_accounts(id),
  direction       entry_direction NOT NULL,
  amount_minor    bigint NOT NULL CHECK (amount_minor > 0),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON ledger_entries (account_id, id);
CREATE INDEX ON ledger_entries (transaction_id);

-- Cached running balance, kept in step by trigger; versioned for safe concurrent updates.
CREATE TABLE ledger_balances (
  account_id      uuid PRIMARY KEY REFERENCES ledger_accounts(id),
  balance_minor   bigint NOT NULL DEFAULT 0,           -- in the account's normal direction
  version         bigint NOT NULL DEFAULT 0,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Money set aside (pending refund, dispute, payout in flight). Available = balance - active holds.
CREATE TABLE fund_holds (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      uuid NOT NULL REFERENCES ledger_accounts(id),
  amount_minor    bigint NOT NULL CHECK (amount_minor > 0),
  reason          text NOT NULL,
  source_type     text NOT NULL,
  source_id       uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  released_at     timestamptz
);
CREATE INDEX ON fund_holds (account_id) WHERE released_at IS NULL;

-- Checked at COMMIT, once the whole journal is in:
--   * debits = credits, at least two lines
--   * every line's account has the journal's currency and test/live mode
--   * no account that may not go negative ends up negative
-- Checking at COMMIT (not per line) means the order of lines inside a journal never matters.
CREATE OR REPLACE FUNCTION check_journal_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  d bigint; c bigint; n int; bad_currency int;
  od_name text; od_balance bigint;
BEGIN
  SELECT COALESCE(SUM(amount_minor) FILTER (WHERE direction = 'debit'), 0),
         COALESCE(SUM(amount_minor) FILTER (WHERE direction = 'credit'), 0),
         COUNT(*)
    INTO d, c, n
    FROM ledger_entries WHERE transaction_id = NEW.transaction_id;
  IF n < 2 OR d <> c THEN
    RAISE EXCEPTION 'Ledger transaction % is unbalanced: debits=% credits=% lines=%', NEW.transaction_id, d, c, n;
  END IF;
  SELECT COUNT(*) INTO bad_currency
    FROM ledger_entries e
    JOIN ledger_accounts a ON a.id = e.account_id
    JOIN ledger_transactions t ON t.id = e.transaction_id
   WHERE e.transaction_id = NEW.transaction_id
     AND (a.currency <> t.currency OR a.livemode <> t.livemode);
  IF bad_currency > 0 THEN
    RAISE EXCEPTION 'Ledger transaction % mixes currencies or test/live accounts', NEW.transaction_id;
  END IF;
  SELECT a.name, b.balance_minor INTO od_name, od_balance
    FROM ledger_entries e
    JOIN ledger_accounts a ON a.id = e.account_id
    JOIN ledger_balances b ON b.account_id = e.account_id
   WHERE e.transaction_id = NEW.transaction_id
     AND NOT a.allow_negative
     AND b.balance_minor < 0
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Insufficient funds in ledger account "%": balance would be %', od_name, od_balance;
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER journal_must_balance
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_journal_balanced();

-- A journal header with no lines at all is also refused at COMMIT.
CREATE OR REPLACE FUNCTION check_journal_has_lines() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT COUNT(*) FROM ledger_entries WHERE transaction_id = NEW.id) < 2 THEN
    RAISE EXCEPTION 'Ledger transaction % has fewer than two lines', NEW.id;
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER journal_must_have_lines
  AFTER INSERT ON ledger_transactions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_journal_has_lines();

-- Keep ledger_balances current. The row lock taken here also queues concurrent
-- journals on the same account, so two payouts can't both spend the same money.
CREATE OR REPLACE FUNCTION apply_entry_to_balance() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  acct ledger_accounts%ROWTYPE;
  delta bigint;
BEGIN
  SELECT * INTO acct FROM ledger_accounts WHERE id = NEW.account_id;
  delta := CASE WHEN NEW.direction::text = acct.normal_balance::text THEN NEW.amount_minor ELSE -NEW.amount_minor END;
  INSERT INTO ledger_balances (account_id, balance_minor, version, updated_at)
       VALUES (NEW.account_id, delta, 1, now())
  ON CONFLICT (account_id) DO UPDATE
       SET balance_minor = ledger_balances.balance_minor + EXCLUDED.balance_minor,
           version = ledger_balances.version + 1,
           updated_at = now();
  RETURN NEW;
END $$;

CREATE TRIGGER ledger_entry_balance
  AFTER INSERT ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION apply_entry_to_balance();

-- The ledger is never edited. Mistakes are fixed with a reversing journal.
CREATE TRIGGER ledger_entries_append_only      BEFORE UPDATE OR DELETE ON ledger_entries      FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER ledger_transactions_append_only BEFORE UPDATE OR DELETE ON ledger_transactions FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- -----------------------------------------------------------------------------
-- 9. CUSTOMERS & PAYMENTS (merchant collections)
-- -----------------------------------------------------------------------------

-- A payer as seen by one merchant.
CREATE TABLE customers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  livemode        boolean NOT NULL,
  user_id         uuid REFERENCES users(id),           -- set if the payer has a Sika wallet
  name            text,
  email           citext,
  phone_e164      text,
  metadata        jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON customers (organization_id, phone_e164);
CREATE INDEX ON customers (user_id) WHERE user_id IS NOT NULL;

-- Saved ways to pay. Cards are tokens from the acquirer only (no card numbers here).
CREATE TABLE payment_methods (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id     uuid REFERENCES customers(id) ON DELETE CASCADE,
  user_id         uuid REFERENCES users(id) ON DELETE CASCADE,
  rail            rail_code NOT NULL REFERENCES rails(code),
  phone_e164      text,                                -- mobile money
  card_token      text,                                -- acquirer token
  card_fingerprint text,                               -- same card across tokens (for risk)
  card_bin        text,
  last4           text,
  exp_month       smallint,
  exp_year        smallint,
  account_name    text,                                -- name returned by telco lookup
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (customer_id IS NOT NULL OR user_id IS NOT NULL)
);

CREATE TABLE payment_links (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  livemode        boolean NOT NULL,
  slug            citext UNIQUE NOT NULL,              -- pay.sika/afua
  title           text NOT NULL,
  description     text,
  amount_minor    bigint CHECK (amount_minor > 0),     -- null = customer types the amount
  currency        char(3) NOT NULL DEFAULT 'GHS' REFERENCES currencies(code),
  max_uses        integer,
  use_count       integer NOT NULL DEFAULT 0,
  active          boolean NOT NULL DEFAULT true,
  expires_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE invoices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  livemode        boolean NOT NULL,
  number          text NOT NULL,
  customer_id     uuid REFERENCES customers(id),
  currency        char(3) NOT NULL DEFAULT 'GHS' REFERENCES currencies(code),
  subtotal_minor  bigint NOT NULL DEFAULT 0,
  tax_minor       bigint NOT NULL DEFAULT 0,           -- VAT / NHIL / GETFund levies if applicable
  total_minor     bigint NOT NULL DEFAULT 0,
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','paid','void','overdue')),
  due_date        date,
  sent_at         timestamptz,
  paid_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, number)
);

CREATE TABLE invoice_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id      uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  description     text NOT NULL,
  quantity        numeric(12,3) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_price_minor bigint NOT NULL,
  amount_minor    bigint NOT NULL
);

CREATE TABLE payments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference         text UNIQUE NOT NULL,              -- SK-7F3K-29QD, shown on receipts
  organization_id   uuid NOT NULL REFERENCES organizations(id),
  livemode          boolean NOT NULL,
  merchant_reference text,                             -- merchant's own order id (AK-20418)
  amount_minor      bigint NOT NULL CHECK (amount_minor > 0),
  currency          char(3) NOT NULL REFERENCES currencies(code),
  fee_minor         bigint NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
  net_minor         bigint GENERATED ALWAYS AS (amount_minor - fee_minor) STORED,
  refunded_minor    bigint NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
  rail              rail_code NOT NULL REFERENCES rails(code),
  channel           payment_channel NOT NULL,
  status            payment_status NOT NULL DEFAULT 'initiated',
  failure_code      text,                              -- insufficient_funds, pin_timeout, declined...
  failure_message   text,
  customer_id       uuid REFERENCES customers(id),
  payment_method_id uuid REFERENCES payment_methods(id),
  payer_phone_e164  text,
  payer_name_resolved text,                            -- "AMA SERWAA MENSAH" shown before paying
  payment_link_id   uuid REFERENCES payment_links(id),
  invoice_id        uuid REFERENCES invoices(id),
  api_key_id        uuid REFERENCES api_keys(id),
  idempotency_key   text,
  description       text,
  metadata          jsonb NOT NULL DEFAULT '{}',
  risk_score        smallint,
  risk_decision     risk_decision,
  expires_at        timestamptz,                       -- USSD prompt timeout
  succeeded_at      timestamptz,
  settled_in_batch_id uuid,                            -- FK added after settlement_batches
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (refunded_minor <= amount_minor),
  CHECK (fee_minor <= amount_minor),
  UNIQUE (organization_id, livemode, idempotency_key)
);
CREATE INDEX ON payments (organization_id, livemode, created_at DESC);
CREATE INDEX ON payments (status, created_at) WHERE status IN ('initiated','pending','requires_action');
CREATE INDEX ON payments (payer_phone_e164, created_at DESC);
CREATE INDEX ON payments (organization_id, merchant_reference);

-- Allowed lifecycle: initiated -> requires_action/pending -> succeeded/failed/expired -> reversed
CREATE OR REPLACE FUNCTION guard_payment_status() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  ok boolean;
BEGIN
  IF NEW.status = OLD.status THEN RETURN NEW; END IF;
  ok := CASE OLD.status
    WHEN 'initiated'       THEN NEW.status IN ('requires_action','pending','succeeded','failed','expired')  -- succeeded: instant Sika-wallet payments
    WHEN 'requires_action' THEN NEW.status IN ('pending','succeeded','failed','expired')
    WHEN 'pending'         THEN NEW.status IN ('succeeded','failed','expired')
    WHEN 'expired'         THEN NEW.status IN ('succeeded')   -- late callback confirms money did move
    WHEN 'failed'          THEN NEW.status IN ('succeeded')   -- reconciliation found the money
    WHEN 'succeeded'       THEN NEW.status IN ('reversed')
    ELSE false
  END;
  IF NOT ok THEN
    RAISE EXCEPTION 'Payment %: illegal status change % -> %', OLD.reference, OLD.status, NEW.status;
  END IF;
  IF NEW.status = 'succeeded' AND NEW.succeeded_at IS NULL THEN
    NEW.succeeded_at := now();
  END IF;
  INSERT INTO payment_status_history (payment_id, from_status, to_status, reason)
       VALUES (OLD.id, OLD.status, NEW.status, NEW.failure_code);
  RETURN NEW;
END $$;

-- Each call we make to a provider for a payment (retries and failovers are separate rows).
CREATE TABLE payment_attempts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id        uuid NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  attempt_number    smallint NOT NULL,
  provider_id       uuid NOT NULL REFERENCES providers(id),
  routing_rule_id   uuid REFERENCES routing_rules(id),
  provider_reference text,                             -- their transaction id
  status            attempt_status NOT NULL DEFAULT 'sent',
  provider_status_code text,
  provider_message  text,
  request_payload   jsonb,                             -- redacted
  response_payload  jsonb,                             -- redacted
  latency_ms        integer,
  cost_minor        bigint,                            -- what the provider charges us
  sent_at           timestamptz NOT NULL DEFAULT now(),
  completed_at      timestamptz,
  UNIQUE (payment_id, attempt_number)
);
CREATE UNIQUE INDEX ON payment_attempts (provider_id, provider_reference) WHERE provider_reference IS NOT NULL;

CREATE TABLE payment_status_history (
  id              bigserial PRIMARY KEY,
  payment_id      uuid NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  from_status     payment_status,
  to_status       payment_status NOT NULL,
  reason          text,
  changed_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER payment_status_history_append_only BEFORE UPDATE OR DELETE ON payment_status_history FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TRIGGER payments_status_guard BEFORE UPDATE OF status ON payments
  FOR EACH ROW EXECUTE FUNCTION guard_payment_status();

-- Record the first status too, so the history is complete from creation.
CREATE OR REPLACE FUNCTION log_payment_created() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO payment_status_history (payment_id, from_status, to_status, reason)
       VALUES (NEW.id, NULL, NEW.status, 'created');
  RETURN NULL;
END $$;

CREATE TRIGGER payments_log_created AFTER INSERT ON payments
  FOR EACH ROW EXECUTE FUNCTION log_payment_created();

-- Raw callbacks from providers, stored before processing so nothing is lost.
CREATE TABLE provider_callbacks (
  id              bigserial PRIMARY KEY,
  provider_id     uuid NOT NULL REFERENCES providers(id),
  provider_reference text,
  signature_valid boolean NOT NULL,
  headers         jsonb,
  body            jsonb NOT NULL,
  received_at     timestamptz NOT NULL DEFAULT now(),
  processed_at    timestamptz,
  processing_error text
);
CREATE INDEX ON provider_callbacks (provider_id, provider_reference);
CREATE INDEX ON provider_callbacks (received_at) WHERE processed_at IS NULL;

CREATE TABLE refunds (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference       text UNIQUE NOT NULL,
  payment_id      uuid NOT NULL REFERENCES payments(id),
  amount_minor    bigint NOT NULL CHECK (amount_minor > 0),
  currency        char(3) NOT NULL REFERENCES currencies(code),
  reason          text,
  status          refund_status NOT NULL DEFAULT 'pending',
  provider_id     uuid REFERENCES providers(id),
  provider_reference text,
  requested_by    uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz
);
CREATE INDEX ON refunds (payment_id);

-- Refunds: only on succeeded payments, same currency, and never more than was paid
-- (pending + succeeded refunds together). A succeeded refund updates payments.refunded_minor.
CREATE OR REPLACE FUNCTION guard_refund() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  p payments%ROWTYPE;
  already bigint;
BEGIN
  SELECT * INTO p FROM payments WHERE id = NEW.payment_id FOR UPDATE;
  IF TG_OP = 'INSERT' THEN
    IF p.status <> 'succeeded' THEN
      RAISE EXCEPTION 'Payment % is %, only succeeded payments can be refunded', p.reference, p.status;
    END IF;
    IF NEW.currency <> p.currency THEN
      RAISE EXCEPTION 'Refund currency % does not match payment currency %', NEW.currency, p.currency;
    END IF;
    SELECT COALESCE(SUM(amount_minor), 0) INTO already
      FROM refunds WHERE payment_id = NEW.payment_id AND status IN ('pending','succeeded');
    IF already + NEW.amount_minor > p.amount_minor THEN
      RAISE EXCEPTION 'Refunds on % would total % but only % was paid', p.reference, already + NEW.amount_minor, p.amount_minor;
    END IF;
  ELSIF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status <> 'pending' THEN
      RAISE EXCEPTION 'Refund % is already %', OLD.reference, OLD.status;
    END IF;
    IF NEW.status = 'succeeded' THEN
      UPDATE payments SET refunded_minor = refunded_minor + NEW.amount_minor WHERE id = NEW.payment_id;
      NEW.completed_at := COALESCE(NEW.completed_at, now());
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER refunds_guard BEFORE INSERT OR UPDATE ON refunds
  FOR EACH ROW EXECUTE FUNCTION guard_refund();

CREATE TABLE disputes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id      uuid NOT NULL REFERENCES payments(id),
  amount_minor    bigint NOT NULL CHECK (amount_minor > 0),
  reason_code     text NOT NULL,
  status          dispute_status NOT NULL DEFAULT 'open',
  evidence        jsonb NOT NULL DEFAULT '{}',
  evidence_due_at timestamptz,
  opened_at       timestamptz NOT NULL DEFAULT now(),
  closed_at       timestamptz
);
CREATE INDEX ON disputes (payment_id);

CREATE TABLE ussd_sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id      text NOT NULL,                       -- from the USSD gateway
  phone_e164      text NOT NULL,
  rail            rail_code,
  state           text NOT NULL,                       -- menu step
  data            jsonb NOT NULL DEFAULT '{}',
  payment_id      uuid REFERENCES payments(id),
  started_at      timestamptz NOT NULL DEFAULT now(),
  ended_at        timestamptz,
  UNIQUE (session_id, phone_e164)
);

-- -----------------------------------------------------------------------------
-- 10. CONSUMER WALLET: wallets, P2P, requests, bills, susu
-- -----------------------------------------------------------------------------

CREATE TABLE wallets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id),
  currency        char(3) NOT NULL DEFAULT 'GHS' REFERENCES currencies(code),
  livemode        boolean NOT NULL DEFAULT true,
  ledger_account_id uuid UNIQUE NOT NULL REFERENCES ledger_accounts(id),
  kyc_tier        wallet_kyc_tier NOT NULL DEFAULT 'tier_0',
  status          wallet_status NOT NULL DEFAULT 'active',
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, currency, livemode)
);

-- Limits per KYC tier (set to match the e-money licence conditions).
CREATE TABLE wallet_tier_limits (
  tier            wallet_kyc_tier NOT NULL,
  currency        char(3) NOT NULL REFERENCES currencies(code),
  max_balance_minor bigint NOT NULL,
  daily_out_minor bigint NOT NULL,
  monthly_out_minor bigint NOT NULL,
  single_txn_minor bigint NOT NULL,
  PRIMARY KEY (tier, currency)
);

-- MoMo wallets / bank accounts a consumer links for top-ups and withdrawals.
CREATE TABLE funding_sources (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind            account_kind NOT NULL,
  rail            rail_code,
  bank_code       text,
  account_number_ciphertext bytea NOT NULL,
  account_last4   text NOT NULL,
  resolved_name   text,
  name_verified   boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  removed_at      timestamptz,
  CHECK ((kind = 'bank' AND bank_code IS NOT NULL AND rail IS NULL)
      OR (kind = 'mobile_money' AND rail IN ('mtn_momo','telecel_cash','at_money')))
);
CREATE INDEX ON funding_sources (user_id) WHERE removed_at IS NULL;

-- Money moving into, out of, or between wallets.
CREATE TABLE transfers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference       text UNIQUE NOT NULL,                -- SK-9QX2-41LM
  kind            text NOT NULL CHECK (kind IN ('p2p','topup','withdrawal','to_external_momo','to_bank')),
  from_wallet_id  uuid REFERENCES wallets(id),
  to_wallet_id    uuid REFERENCES wallets(id),
  funding_source_id uuid REFERENCES funding_sources(id),
  external_rail   rail_code,
  external_account_e164 text,                          -- recipient MoMo number when not on Sika
  recipient_name_resolved text,                        -- name check shown before sending
  amount_minor    bigint NOT NULL CHECK (amount_minor > 0),
  fee_minor       bigint NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
  currency        char(3) NOT NULL REFERENCES currencies(code),
  note            text,                                -- "Chop money"
  status          transfer_status NOT NULL DEFAULT 'initiated',
  provider_id     uuid REFERENCES providers(id),
  provider_reference text,
  risk_score      smallint,
  risk_decision   risk_decision,
  initiated_by    uuid NOT NULL REFERENCES users(id),
  idempotency_key text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz,
  UNIQUE (initiated_by, idempotency_key),              -- scoped per user, so two people's keys can't clash
  CHECK (from_wallet_id IS DISTINCT FROM to_wallet_id),
  -- each kind must say where the money comes from and goes to
  CHECK (CASE kind
    WHEN 'p2p'              THEN from_wallet_id IS NOT NULL AND to_wallet_id IS NOT NULL
    WHEN 'topup'            THEN to_wallet_id IS NOT NULL AND from_wallet_id IS NULL AND funding_source_id IS NOT NULL
    WHEN 'withdrawal'       THEN from_wallet_id IS NOT NULL AND to_wallet_id IS NULL AND funding_source_id IS NOT NULL
    WHEN 'to_external_momo' THEN from_wallet_id IS NOT NULL AND to_wallet_id IS NULL
                                 AND external_rail IN ('mtn_momo','telecel_cash','at_money') AND external_account_e164 IS NOT NULL
    WHEN 'to_bank'          THEN from_wallet_id IS NOT NULL AND to_wallet_id IS NULL AND funding_source_id IS NOT NULL
  END)
);
CREATE INDEX ON transfers (from_wallet_id, created_at DESC);
CREATE INDEX ON transfers (to_wallet_id, created_at DESC);

-- Same lifecycle rules for wallet transfers and bill payments.
CREATE OR REPLACE FUNCTION guard_transfer_status() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE ok boolean;
BEGIN
  IF NEW.status = OLD.status THEN RETURN NEW; END IF;
  ok := CASE OLD.status
    WHEN 'initiated' THEN NEW.status IN ('pending','succeeded','failed')
    WHEN 'pending'   THEN NEW.status IN ('succeeded','failed')
    WHEN 'failed'    THEN NEW.status IN ('succeeded')     -- reconciliation found the money moved
    WHEN 'succeeded' THEN NEW.status IN ('reversed')
    ELSE false
  END;
  IF NOT ok THEN
    RAISE EXCEPTION '% %: illegal status change % -> %', TG_TABLE_NAME, OLD.reference, OLD.status, NEW.status;
  END IF;
  IF NEW.status = 'succeeded' THEN NEW.completed_at := COALESCE(NEW.completed_at, now()); END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER transfers_status_guard BEFORE UPDATE OF status ON transfers
  FOR EACH ROW EXECUTE FUNCTION guard_transfer_status();

CREATE TABLE money_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_wallet_id uuid NOT NULL REFERENCES wallets(id),
  payer_user_id   uuid REFERENCES users(id),
  payer_phone_e164 text,
  amount_minor    bigint NOT NULL CHECK (amount_minor > 0),
  currency        char(3) NOT NULL REFERENCES currencies(code),
  note            text,
  status          request_status NOT NULL DEFAULT 'open',
  transfer_id     uuid REFERENCES transfers(id),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '7 days',
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE billers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text UNIQUE NOT NULL,                -- 'ecg_prepaid', 'ghana_water', 'dstv'
  name            text NOT NULL,
  category        bill_category NOT NULL,
  account_label   text NOT NULL,                       -- 'Meter number', 'Smartcard number'
  provider_id     uuid REFERENCES providers(id),
  active          boolean NOT NULL DEFAULT true
);

CREATE TABLE bill_payments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference       text UNIQUE NOT NULL,
  wallet_id       uuid NOT NULL REFERENCES wallets(id),
  biller_id       uuid NOT NULL REFERENCES billers(id),
  customer_account text NOT NULL,                      -- meter / phone / smartcard number
  customer_name_resolved text,
  amount_minor    bigint NOT NULL CHECK (amount_minor > 0),
  fee_minor       bigint NOT NULL DEFAULT 0,
  currency        char(3) NOT NULL REFERENCES currencies(code),
  status          transfer_status NOT NULL DEFAULT 'initiated',
  token           text,                                -- prepaid electricity token
  provider_reference text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz
);
CREATE INDEX ON bill_payments (wallet_id, created_at DESC);
CREATE TRIGGER bill_payments_status_guard BEFORE UPDATE OF status ON bill_payments
  FOR EACH ROW EXECUTE FUNCTION guard_transfer_status();

-- Susu: rotating group savings. Each cycle, everyone contributes and one member collects.
CREATE TABLE susu_groups (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL,                       -- 'Serwaa family'
  created_by      uuid NOT NULL REFERENCES users(id),
  contribution_minor bigint NOT NULL CHECK (contribution_minor > 0),
  currency        char(3) NOT NULL DEFAULT 'GHS' REFERENCES currencies(code),
  frequency       susu_frequency NOT NULL,
  contribution_day smallint,                           -- 1-7 for weekly (5 = Friday)
  pot_ledger_account_id uuid UNIQUE REFERENCES ledger_accounts(id),
  status          susu_status NOT NULL DEFAULT 'forming',
  starts_on       date,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE susu_members (
  group_id        uuid NOT NULL REFERENCES susu_groups(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id),
  wallet_id       uuid NOT NULL REFERENCES wallets(id),
  payout_position smallint NOT NULL,                   -- order they collect in
  joined_at       timestamptz NOT NULL DEFAULT now(),
  left_at         timestamptz,
  PRIMARY KEY (group_id, user_id),
  UNIQUE (group_id, payout_position)
);

CREATE TABLE susu_cycles (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id        uuid NOT NULL REFERENCES susu_groups(id) ON DELETE CASCADE,
  cycle_number    smallint NOT NULL,
  due_date        date NOT NULL,
  recipient_user_id uuid NOT NULL REFERENCES users(id),
  payout_transfer_id uuid REFERENCES transfers(id),
  paid_out_at     timestamptz,
  UNIQUE (group_id, cycle_number)
);

CREATE TABLE susu_contributions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cycle_id        uuid NOT NULL REFERENCES susu_cycles(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id),
  amount_minor    bigint NOT NULL CHECK (amount_minor > 0),
  transfer_id     uuid REFERENCES transfers(id),
  paid_at         timestamptz,
  UNIQUE (cycle_id, user_id)
);

-- -----------------------------------------------------------------------------
-- 11. FRAUD & RISK
-- -----------------------------------------------------------------------------

CREATE TABLE risk_rules (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text UNIQUE NOT NULL,                -- velocity_phone_5m, amount_anomaly, geo_mismatch
  description     text NOT NULL,
  applies_to      text NOT NULL CHECK (applies_to IN ('payment','transfer','payout','signup')),
  weight          smallint NOT NULL CHECK (weight BETWEEN 0 AND 100),
  config          jsonb NOT NULL DEFAULT '{}',         -- thresholds, windows
  active          boolean NOT NULL DEFAULT true,
  updated_by      uuid REFERENCES users(id),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE risk_thresholds (
  applies_to      text PRIMARY KEY,
  review_at       smallint NOT NULL,                   -- score >= this -> manual review
  block_at        smallint NOT NULL,                   -- score >= this -> block
  CHECK (review_at < block_at)
);

CREATE TABLE risk_assessments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type    text NOT NULL CHECK (subject_type IN ('payment','transfer','payout','signup')),
  subject_id      uuid NOT NULL,
  organization_id uuid REFERENCES organizations(id),
  user_id         uuid REFERENCES users(id),
  score           smallint NOT NULL CHECK (score BETWEEN 0 AND 100),
  decision        risk_decision NOT NULL,
  signals         jsonb NOT NULL,                      -- [{"rule":"velocity_phone_5m","weight":30,"detail":"6 in 4 min"}]
  device_id       uuid REFERENCES devices(id),
  ip              inet,
  model_version   text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON risk_assessments (subject_type, subject_id);

CREATE TABLE review_cases (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id   uuid UNIQUE NOT NULL REFERENCES risk_assessments(id),
  status          case_status NOT NULL DEFAULT 'open',
  assigned_to     uuid REFERENCES users(id),
  decided_by      uuid REFERENCES users(id),
  decision_note   text,
  opened_at       timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz
);
CREATE INDEX ON review_cases (status, opened_at) WHERE status = 'open';

CREATE TABLE blocklist_entries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            blocklist_kind NOT NULL,
  value_hash      text NOT NULL,                       -- hashed phone / fingerprint / ip
  reason          text NOT NULL,
  added_by        uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz,
  UNIQUE (kind, value_hash)
);

-- -----------------------------------------------------------------------------
-- 12. SETTLEMENT, PAYOUTS & RECONCILIATION
-- -----------------------------------------------------------------------------

CREATE TABLE settlement_batches (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  currency        char(3) NOT NULL REFERENCES currencies(code),
  period_start    timestamptz NOT NULL,
  period_end      timestamptz NOT NULL,
  gross_minor     bigint NOT NULL DEFAULT 0,
  fees_minor      bigint NOT NULL DEFAULT 0,
  refunds_minor   bigint NOT NULL DEFAULT 0,
  adjustments_minor bigint NOT NULL DEFAULT 0,
  net_minor       bigint NOT NULL DEFAULT 0,
  status          settlement_status NOT NULL DEFAULT 'open',
  hold_reason     text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, currency, period_start),
  CHECK (period_end > period_start)
);

ALTER TABLE payments
  ADD CONSTRAINT payments_settlement_fk FOREIGN KEY (settled_in_batch_id) REFERENCES settlement_batches(id);

CREATE TABLE payouts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference       text UNIQUE NOT NULL,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  settlement_batch_id uuid UNIQUE REFERENCES settlement_batches(id),  -- null for on-demand payouts
  settlement_account_id uuid NOT NULL REFERENCES settlement_accounts(id),
  amount_minor    bigint NOT NULL CHECK (amount_minor > 0),
  currency        char(3) NOT NULL REFERENCES currencies(code),
  status          payout_status NOT NULL DEFAULT 'pending',
  provider_id     uuid REFERENCES providers(id),
  provider_reference text,
  failure_reason  text,
  requested_by    uuid REFERENCES users(id),
  approved_by     uuid REFERENCES users(id),           -- second person for large payouts
  created_at      timestamptz NOT NULL DEFAULT now(),
  paid_at         timestamptz,
  CHECK (approved_by IS NULL OR approved_by IS DISTINCT FROM requested_by)  -- nobody approves their own payout
);
CREATE INDEX ON payouts (organization_id, created_at DESC);

CREATE OR REPLACE FUNCTION guard_payout_status() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE ok boolean;
BEGIN
  IF NEW.status = OLD.status THEN RETURN NEW; END IF;
  ok := CASE OLD.status
    WHEN 'pending'    THEN NEW.status IN ('processing','failed')
    WHEN 'processing' THEN NEW.status IN ('paid','failed')
    WHEN 'paid'       THEN NEW.status IN ('returned')     -- bank sent it back (closed account etc.)
    ELSE false
  END;
  IF NOT ok THEN
    RAISE EXCEPTION 'Payout %: illegal status change % -> %', OLD.reference, OLD.status, NEW.status;
  END IF;
  IF NEW.status = 'paid' THEN NEW.paid_at := COALESCE(NEW.paid_at, now()); END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER payouts_status_guard BEFORE UPDATE OF status ON payouts
  FOR EACH ROW EXECUTE FUNCTION guard_payout_status();

-- Statements we import from each provider and the bank.
CREATE TABLE provider_statements (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id     uuid NOT NULL REFERENCES providers(id),
  period_start    timestamptz NOT NULL,
  period_end      timestamptz NOT NULL,
  source_file_key text,
  sha256          text NOT NULL,
  line_count      integer NOT NULL DEFAULT 0,
  imported_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_id, sha256)
);

CREATE TABLE provider_statement_lines (
  id              bigserial PRIMARY KEY,
  statement_id    uuid NOT NULL REFERENCES provider_statements(id) ON DELETE CASCADE,
  provider_reference text NOT NULL,
  our_reference   text,
  amount_minor    bigint NOT NULL,
  fee_minor       bigint NOT NULL DEFAULT 0,
  currency        char(3) NOT NULL,
  status          text NOT NULL,
  occurred_at     timestamptz NOT NULL,
  raw             jsonb NOT NULL
);
CREATE INDEX ON provider_statement_lines (provider_reference);

CREATE TABLE reconciliation_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            text NOT NULL CHECK (kind IN ('intraday','end_of_day')),
  provider_id     uuid REFERENCES providers(id),       -- null = all providers
  period_start    timestamptz NOT NULL,
  period_end      timestamptz NOT NULL,
  matched_count   integer NOT NULL DEFAULT 0,
  auto_resolved_count integer NOT NULL DEFAULT 0,
  exception_count integer NOT NULL DEFAULT 0,
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz
);

CREATE TABLE reconciliation_items (
  id              bigserial PRIMARY KEY,
  run_id          uuid NOT NULL REFERENCES reconciliation_runs(id) ON DELETE CASCADE,
  statement_line_id bigint REFERENCES provider_statement_lines(id),
  payment_attempt_id uuid REFERENCES payment_attempts(id),
  transfer_id     uuid REFERENCES transfers(id),
  payout_id       uuid REFERENCES payouts(id),
  match           recon_match NOT NULL,
  internal_amount_minor bigint,
  external_amount_minor bigint,
  resolution      recon_resolution NOT NULL DEFAULT 'none',
  resolved_by     uuid REFERENCES users(id),
  resolution_note text,
  adjustment_txn_id uuid REFERENCES ledger_transactions(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  resolved_at     timestamptz
);
CREATE INDEX recon_open_items ON reconciliation_items (run_id) WHERE resolution = 'none' AND match <> 'matched';
CREATE INDEX ON reconciliation_items (payment_attempt_id) WHERE payment_attempt_id IS NOT NULL;
CREATE INDEX ON reconciliation_items (statement_line_id) WHERE statement_line_id IS NOT NULL;

-- Daily proof: sum of all wallets = real money in the pool account (minus in-transit).
CREATE TABLE pool_balance_snapshots (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id          uuid REFERENCES reconciliation_runs(id),
  currency        char(3) NOT NULL REFERENCES currencies(code),
  bank_balance_minor   bigint NOT NULL,                -- from partner bank statement
  in_transit_minor     bigint NOT NULL,
  ledger_liabilities_minor bigint NOT NULL,            -- all merchant + consumer wallets
  difference_minor bigint GENERATED ALWAYS AS (bank_balance_minor - in_transit_minor - ledger_liabilities_minor) STORED,
  taken_at        timestamptz NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- 13. NOTIFICATIONS
-- -----------------------------------------------------------------------------

CREATE TABLE notifications (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid REFERENCES users(id) ON DELETE CASCADE,
  organization_id uuid REFERENCES organizations(id) ON DELETE CASCADE,
  channel         notify_channel NOT NULL,
  destination     text NOT NULL,
  template        text NOT NULL,                       -- payment_received, otp_code, payout_sent
  language        text NOT NULL DEFAULT 'en',
  variables       jsonb NOT NULL DEFAULT '{}',
  status          notify_status NOT NULL DEFAULT 'queued',
  provider_message_id text,
  error           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz
);
CREATE INDEX ON notifications (status, created_at) WHERE status = 'queued';

-- -----------------------------------------------------------------------------
-- 14. AUDIT LOG (immutable, for disputes and the regulator)
-- -----------------------------------------------------------------------------

CREATE TABLE audit_logs (
  id              bigserial,
  actor_type      actor_type NOT NULL,
  actor_id        uuid,
  organization_id uuid,
  action          text NOT NULL,                       -- routing_rule.updated, payout.approved, kyc.approved
  entity_type     text NOT NULL,
  entity_id       uuid,
  before          jsonb,
  after           jsonb,
  ip              inet,
  user_agent      text,
  request_id      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);
CREATE TABLE audit_logs_default PARTITION OF audit_logs DEFAULT;
CREATE INDEX ON audit_logs (entity_type, entity_id, created_at DESC);
CREATE INDEX ON audit_logs (organization_id, created_at DESC);
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- -----------------------------------------------------------------------------
-- 15. updated_at TRIGGERS
-- -----------------------------------------------------------------------------

CREATE TRIGGER users_updated_at         BEFORE UPDATE ON users             FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER orgs_updated_at          BEFORE UPDATE ON organizations     FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER business_updated_at      BEFORE UPDATE ON business_profiles FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER payments_updated_at      BEFORE UPDATE ON payments          FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER routing_rules_updated_at BEFORE UPDATE ON routing_rules     FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER risk_rules_updated_at    BEFORE UPDATE ON risk_rules        FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- -----------------------------------------------------------------------------
-- 16. HANDY VIEWS
-- -----------------------------------------------------------------------------

-- Available = posted balance minus money on hold.
CREATE VIEW account_available_balances AS
SELECT a.id AS account_id, a.owner_type, a.owner_id, a.purpose, a.currency, a.livemode,
       COALESCE(b.balance_minor, 0) AS balance_minor,
       COALESCE(h.held_minor, 0)    AS held_minor,
       COALESCE(b.balance_minor, 0) - COALESCE(h.held_minor, 0) AS available_minor
  FROM ledger_accounts a
  LEFT JOIN ledger_balances b ON b.account_id = a.id
  LEFT JOIN (SELECT account_id, SUM(amount_minor) AS held_minor
               FROM fund_holds WHERE released_at IS NULL GROUP BY account_id) h ON h.account_id = a.id;

-- Merchant dashboard: today's numbers per organization.
CREATE VIEW merchant_daily_summary AS
SELECT organization_id, livemode, currency,
       date_trunc('day', created_at AT TIME ZONE 'Africa/Accra') AS day,
       COUNT(*) FILTER (WHERE status = 'succeeded')                 AS successful_count,
       COUNT(*)                                                     AS attempted_count,
       COALESCE(SUM(amount_minor) FILTER (WHERE status = 'succeeded'), 0) AS volume_minor,
       ROUND(100.0 * COUNT(*) FILTER (WHERE status = 'succeeded') / NULLIF(COUNT(*), 0), 1) AS success_rate_pct
  FROM payments
 GROUP BY 1, 2, 3, 4;

-- Ops console: provider health in the last 15 minutes.
CREATE VIEW provider_health_now AS
SELECT pa.provider_id, p.rail,
       COUNT(*) AS attempts,
       ROUND(100.0 * COUNT(*) FILTER (WHERE pa.status = 'succeeded') / NULLIF(COUNT(*), 0), 1) AS success_pct,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY pa.latency_ms) AS p95_latency_ms
  FROM payment_attempts pa
  JOIN payments p ON p.id = pa.payment_id
 WHERE pa.sent_at > now() - interval '15 minutes'
 GROUP BY 1, 2;

-- -----------------------------------------------------------------------------
-- 17. SEED DATA
-- -----------------------------------------------------------------------------

INSERT INTO currencies (code, name, minor_units, symbol) VALUES
  ('GHS', 'Ghana cedi', 2, '₵'),
  ('USD', 'US dollar', 2, '$');

INSERT INTO rails (code, display_name, is_card, phone_prefixes) VALUES
  ('mtn_momo',        'MTN MoMo',          false, '{024,025,053,054,055,059}'),
  ('telecel_cash',    'Telecel Cash',      false, '{020,050}'),
  ('at_money',        'AT Money',          false, '{026,027,056,057}'),
  ('card_visa',       'Visa',              true,  '{}'),
  ('card_mastercard', 'Mastercard',        true,  '{}'),
  ('bank_transfer',   'Bank transfer',     false, '{}'),
  ('sika_wallet',     'Sika wallet',       false, '{}');

INSERT INTO risk_thresholds (applies_to, review_at, block_at) VALUES
  ('payment', 55, 85), ('transfer', 55, 85), ('payout', 50, 80), ('signup', 60, 90);

INSERT INTO pricing_plans (name, is_default) VALUES ('Standard', true);

COMMIT;
