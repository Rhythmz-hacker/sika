-- =============================================================================
--  0005_paystack_provider.sql — Register Paystack provider & live routing rules
-- =============================================================================

BEGIN;
SET search_path TO sika, public;

INSERT INTO providers (code, name, kind, adapter_class, active)
VALUES ('paystack', 'Paystack', 'aggregator', 'PaystackAdapter', true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO provider_rails (provider_id, rail, supports_collect, supports_disburse, cost_percent_bps, cost_fixed_minor, active)
SELECT p.id, r.rail, true, (r.rail IN ('mtn_momo', 'telecel_cash', 'at_money')),
       CASE WHEN r.rail IN ('card_visa', 'card_mastercard') THEN 195 ELSE 100 END,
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
WHERE p.code = 'paystack'
ON CONFLICT (provider_id, rail) DO NOTHING;

-- Seed live routing rules for Paystack (active=false until PAYSTACK_SECRET_KEY is configured in production)
INSERT INTO routing_rules (rail, provider_id, mode, priority, traffic_percent, conditions, livemode, active)
SELECT pr.rail, pr.provider_id, 'primary'::route_mode, 10, 100, '{}'::jsonb, true, false
FROM provider_rails pr
JOIN providers p ON p.id = pr.provider_id
WHERE p.code = 'paystack'
  AND NOT EXISTS (
    SELECT 1 FROM routing_rules rr
    WHERE rr.rail = pr.rail AND rr.provider_id = pr.provider_id AND rr.livemode = true
  );

COMMIT;
