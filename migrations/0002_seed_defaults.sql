-- =============================================================================
--  0002_seed_defaults.sql — Default platform accounts, sandbox provider,
--  pricing rules, wallet tier limits, billers, and risk rules.
-- =============================================================================

BEGIN;
SET search_path TO sika, public;

-- 1. Sandbox Aggregator Provider
INSERT INTO providers (code, name, kind, adapter_class, active)
VALUES ('sandbox_aggregator', 'Sika Sandbox Aggregator', 'aggregator', 'SandboxAggregatorAdapter', true)
ON CONFLICT (code) DO NOTHING;

-- Enable MoMo & Card rails on sandbox_aggregator
INSERT INTO provider_rails (provider_id, rail, supports_collect, supports_disburse, cost_percent_bps, cost_fixed_minor, active)
SELECT p.id, r.rail, true, (r.rail IN ('mtn_momo', 'telecel_cash', 'at_money')),
       CASE WHEN r.rail IN ('card_visa', 'card_mastercard') THEN 250 ELSE 100 END,
       0, true
FROM providers p
CROSS JOIN (
  VALUES
    ('mtn_momo'::rail_code),
    ('telecel_cash'::rail_code),
    ('at_money'::rail_code),
    ('card_visa'::rail_code),
    ('card_mastercard'::rail_code)
) AS r(rail)
WHERE p.code = 'sandbox_aggregator'
ON CONFLICT (provider_id, rail) DO NOTHING;

-- Default routing rules (test mode + initial live placeholder)
INSERT INTO routing_rules (rail, provider_id, mode, priority, traffic_percent, conditions, livemode, active)
SELECT pr.rail, pr.provider_id, 'primary'::route_mode, 100, 100, '{}'::jsonb, lm.livemode, true
FROM provider_rails pr
JOIN providers p ON p.id = pr.provider_id
CROSS JOIN (VALUES (false), (true)) AS lm(livemode)
WHERE p.code = 'sandbox_aggregator'
  AND NOT EXISTS (
    SELECT 1 FROM routing_rules rr
    WHERE rr.rail = pr.rail AND rr.provider_id = pr.provider_id AND rr.livemode = lm.livemode
  );

-- 2. Standard Pricing Rules (GHS)
INSERT INTO pricing_rules (plan_id, rail, percent_bps, fixed_minor, cap_minor, min_minor, currency)
SELECT pp.id, r.rail, r.percent_bps, 0, r.cap_minor, 10, 'GHS'
FROM pricing_plans pp
CROSS JOIN (
  VALUES
    ('mtn_momo'::rail_code,        195, 20000::bigint),
    ('telecel_cash'::rail_code,    195, 20000::bigint),
    ('at_money'::rail_code,        195, 20000::bigint),
    ('card_visa'::rail_code,       295, NULL::bigint),
    ('card_mastercard'::rail_code, 295, NULL::bigint),
    ('sika_wallet'::rail_code,     100, 10000::bigint)
) AS r(rail, percent_bps, cap_minor)
WHERE pp.name = 'Standard'
ON CONFLICT (plan_id, rail, currency) DO NOTHING;

-- 3. Consumer Wallet KYC Tier Limits (GHS, in pesewas)
INSERT INTO wallet_tier_limits (tier, currency, max_balance_minor, daily_out_minor, monthly_out_minor, single_txn_minor)
VALUES
  ('tier_0', 'GHS',    100000,   50000,   200000,   20000),  -- GHS 1,000 max / 500 daily
  ('tier_1', 'GHS',   1000000,  200000,  1000000,  100000),  -- GHS 10,000 max / 2,000 daily
  ('tier_2', 'GHS',   5000000, 1000000,  5000000,  500000),  -- GHS 50,000 max / 10,000 daily
  ('tier_3', 'GHS',  20000000, 5000000, 20000000, 2000000)   -- GHS 200,000 max / 50,000 daily
ON CONFLICT (tier, currency) DO NOTHING;

-- 4. Default Billers
INSERT INTO billers (code, name, category, account_label, provider_id, active)
SELECT b.code, b.name, b.category::bill_category, b.account_label, p.id, true
FROM providers p
CROSS JOIN (
  VALUES
    ('ecg_prepaid', 'ECG Prepaid',   'electricity', 'Meter number'),
    ('ghana_water', 'Ghana Water',   'water',       'Account number'),
    ('dstv',        'DStv Ghana',    'tv',          'Smartcard number'),
    ('mtn_airtime', 'MTN Airtime',   'airtime',     'Phone number')
) AS b(code, name, category, account_label)
WHERE p.code = 'sandbox_aggregator'
ON CONFLICT (code) DO NOTHING;

-- 5. Default Risk Rules
INSERT INTO risk_rules (code, description, applies_to, weight, config, active)
VALUES
  ('velocity_phone_5m', 'High attempt rate from same phone in 5 minutes', 'payment', 35, '{"window_sec":300,"max_attempts":5}'::jsonb, true),
  ('velocity_ip_5m',    'High attempt rate from same IP in 5 minutes',    'payment', 25, '{"window_sec":300,"max_attempts":15}'::jsonb, true),
  ('amount_anomaly',    'Amount exceeds 3x merchant typical limit',       'payment', 30, '{"multiplier":3}'::jsonb, true),
  ('blocklist_match',   'Phone, IP, or device matches active blocklist',  'payment', 90, '{}'::jsonb, true)
ON CONFLICT (code) DO NOTHING;

-- 6. Platform & Pool Ledger Accounts (test & live, GHS)
-- bank_pool / pool is an asset (debit-normal, allow_negative = true for test/clearing tracking)
-- provider / provider_clearing is an asset/clearing account (debit-normal, allow_negative = true)
-- platform / fees_revenue is revenue (credit-normal, allow_negative = false)
INSERT INTO ledger_accounts (owner_type, owner_id, purpose, currency, livemode, normal_balance, allow_negative, name)
VALUES
  ('bank_pool', NULL, 'pool',         'GHS', false, 'debit',  true, 'Sandbox Pooled Trust Account (GHS)'),
  ('bank_pool', NULL, 'pool',         'GHS', true,  'debit',  true, 'Live Pooled Trust Account (GHS)'),
  ('platform',  NULL, 'fees_revenue', 'GHS', false, 'credit', false, 'Sandbox Platform Fees Revenue (GHS)'),
  ('platform',  NULL, 'fees_revenue', 'GHS', true,  'credit', false, 'Live Platform Fees Revenue (GHS)'),
  ('platform',  NULL, 'suspense',     'GHS', false, 'credit', true, 'Sandbox Suspense (GHS)'),
  ('platform',  NULL, 'suspense',     'GHS', true,  'credit', true, 'Live Suspense (GHS)')
ON CONFLICT DO NOTHING;

INSERT INTO ledger_accounts (owner_type, owner_id, purpose, currency, livemode, normal_balance, allow_negative, name)
SELECT 'provider', p.id, 'provider_clearing', 'GHS', lm.livemode, 'debit', true,
       CASE WHEN lm.livemode THEN 'Live Clearing: ' || p.name ELSE 'Sandbox Clearing: ' || p.name END
FROM providers p
CROSS JOIN (VALUES (false), (true)) AS lm(livemode)
WHERE p.code = 'sandbox_aggregator'
ON CONFLICT DO NOTHING;

COMMIT;
