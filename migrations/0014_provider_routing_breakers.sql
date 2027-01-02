-- 0014_provider_routing_breakers.sql
-- Adds per provider+method circuit breaker event log, payment routing_decision column,
-- and seeds a secondary sandbox provider adapter for routing & failover.

CREATE TABLE IF NOT EXISTS sika.provider_breaker_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id uuid NOT NULL REFERENCES sika.providers(id) ON DELETE CASCADE,
  provider_code text NOT NULL,
  rail sika.rail_code NOT NULL,
  from_state text NOT NULL CHECK (from_state IN ('closed', 'open', 'half_open')),
  to_state text NOT NULL CHECK (to_state IN ('closed', 'open', 'half_open')),
  reason text NOT NULL,
  failure_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS provider_breaker_events_idx
  ON sika.provider_breaker_events (provider_id, rail, created_at DESC);

ALTER TABLE sika.payments
  ADD COLUMN IF NOT EXISTS routing_decision jsonb;

GRANT SELECT, INSERT ON sika.provider_breaker_events TO sika_app;

-- Seed secondary sandbox provider for failover & weighted routing tests
INSERT INTO sika.providers (code, name, kind, adapter_class, active)
VALUES ('sandbox_secondary', 'Sandbox Secondary Provider', 'aggregator', 'SecondarySandboxAdapter', true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO sika.provider_rails (provider_id, rail, supports_collect, supports_disburse, active)
SELECT p.id, r.rail::sika.rail_code, true, true, true
FROM sika.providers p
CROSS JOIN (VALUES ('mtn_momo'), ('telecel_cash'), ('at_money'), ('card_visa'), ('card_mastercard')) AS r(rail)
WHERE p.code = 'sandbox_secondary'
ON CONFLICT (provider_id, rail) DO NOTHING;

INSERT INTO sika.routing_rules (rail, provider_id, livemode, priority, traffic_percent, active)
SELECT r.rail::sika.rail_code, p.id, lm.livemode, 200, 0, true
FROM sika.providers p
CROSS JOIN (VALUES ('mtn_momo'), ('telecel_cash'), ('at_money'), ('card_visa'), ('card_mastercard')) AS r(rail)
CROSS JOIN (VALUES (false), (true)) AS lm(livemode)
WHERE p.code = 'sandbox_secondary'
  AND NOT EXISTS (
    SELECT 1 FROM sika.routing_rules rr
    WHERE rr.rail = r.rail::sika.rail_code AND rr.provider_id = p.id AND rr.livemode = lm.livemode
  );
