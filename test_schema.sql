-- =============================================================================
--  SIKA SCHEMA SELF-CHECKING TESTS (for CI)
-- =============================================================================
--  Run against a FRESH database that has ONLY sika_schema.sql applied (no seeds):
--    psql -v ON_ERROR_STOP=1 -f test_schema.sql
--  Every test checks its own result. Exit code 0 = all passed.
--  Any broken rule stops the run with "TEST n FAILED: ..." and exit code 3.
-- =============================================================================

SET search_path TO sika, public;
SET client_min_messages TO notice;
\o /dev/null

-- Helper: run SQL that MUST fail, with an error message containing `pattern`.
-- SET CONSTRAINTS ALL IMMEDIATE makes deferred ledger checks fire inside the test.
CREATE OR REPLACE FUNCTION pg_temp.expect_error(test_name text, sql text, pattern text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE sql;
    SET CONSTRAINTS ALL IMMEDIATE;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM ILIKE '%' || pattern || '%' THEN
      RAISE NOTICE '% passed (blocked: %)', test_name, SQLERRM;
      RETURN;
    END IF;
    RAISE EXCEPTION '% FAILED: expected error containing "%", got: %', test_name, pattern, SQLERRM;
  END;
  RAISE EXCEPTION '% FAILED: expected an error containing "%", but the statement succeeded', test_name, pattern;
END $$;

-- Helper: assert a condition.
CREATE OR REPLACE FUNCTION pg_temp.check(test_name text, ok boolean, detail text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS DISTINCT FROM true THEN
    RAISE EXCEPTION '% FAILED: %', test_name, detail;
  END IF;
  RAISE NOTICE '% passed', test_name;
END $$;

-- ---------------------------------------------------------------- setup
INSERT INTO organizations (id, public_id, type, display_name) VALUES
  ('11111111-1111-1111-1111-111111111111', 'MID-TEST01', 'merchant', 'Afua''s Kitchen');
INSERT INTO ledger_accounts (id, owner_type, owner_id, purpose, currency, livemode, normal_balance, name) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001', 'organization', '11111111-1111-1111-1111-111111111111', 'available', 'GHS', true, 'credit', 'Merchant available'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'platform', NULL, 'fees_revenue', 'GHS', true, 'credit', 'Platform fees'),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'provider', NULL, 'provider_clearing', 'GHS', true, 'debit', 'Aggregator clearing'),
  ('aaaaaaaa-0000-0000-0000-000000000004', 'organization', '11111111-1111-1111-1111-111111111111', 'available', 'GHS', false, 'credit', 'Merchant TEST-mode available');

-- ---------------------------------------------------------------- TEST 1
BEGIN;
INSERT INTO ledger_transactions (id, type, description, currency, livemode, source_type, source_id, idempotency_key)
VALUES ('bbbbbbbb-0000-0000-0000-000000000001', 'payment_capture', 'capture', 'GHS', true, 'payment', gen_random_uuid(), 'payment:1:capture');
INSERT INTO ledger_entries (transaction_id, account_id, direction, amount_minor) VALUES
  ('bbbbbbbb-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000003', 'debit',  24500),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'credit', 24010),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002', 'credit',   490);
COMMIT;
SELECT pg_temp.check('TEST 1 balanced journal posts',
  (SELECT balance_minor FROM ledger_balances WHERE account_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 24010
  AND (SELECT balance_minor FROM ledger_balances WHERE account_id = 'aaaaaaaa-0000-0000-0000-000000000002') = 490
  AND (SELECT balance_minor FROM ledger_balances WHERE account_id = 'aaaaaaaa-0000-0000-0000-000000000003') = 24500,
  'balances after capture should be 24010 / 490 / 24500');

-- ---------------------------------------------------------------- TEST 2-5
SELECT pg_temp.expect_error('TEST 2 unbalanced journal', $sql$
  INSERT INTO ledger_transactions (id, type, description, currency, livemode, source_type, source_id, idempotency_key)
  VALUES ('bbbbbbbb-0000-0000-0000-000000000002', 'adjustment', 'bad', 'GHS', true, 'manual', gen_random_uuid(), 'bad:2');
  INSERT INTO ledger_entries (transaction_id, account_id, direction, amount_minor) VALUES
    ('bbbbbbbb-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000003', 'debit', 1000),
    ('bbbbbbbb-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', 'credit', 999);
$sql$, 'unbalanced');

SELECT pg_temp.expect_error('TEST 3 same idempotency key twice', $sql$
  INSERT INTO ledger_transactions (type, description, currency, livemode, source_type, source_id, idempotency_key)
  VALUES ('payment_capture', 'dup', 'GHS', true, 'payment', gen_random_uuid(), 'payment:1:capture');
$sql$, 'duplicate key');

SELECT pg_temp.expect_error('TEST 4 overdraw merchant account', $sql$
  INSERT INTO ledger_transactions (id, type, description, currency, livemode, source_type, source_id, idempotency_key)
  VALUES ('bbbbbbbb-0000-0000-0000-000000000004', 'payout', 'too big', 'GHS', true, 'payout', gen_random_uuid(), 'payout:big');
  INSERT INTO ledger_entries (transaction_id, account_id, direction, amount_minor) VALUES
    ('bbbbbbbb-0000-0000-0000-000000000004', 'aaaaaaaa-0000-0000-0000-000000000001', 'debit', 99999),
    ('bbbbbbbb-0000-0000-0000-000000000004', 'aaaaaaaa-0000-0000-0000-000000000003', 'credit', 99999);
$sql$, 'insufficient funds');

SELECT pg_temp.expect_error('TEST 5 edit a ledger entry', $sql$
  UPDATE ledger_entries SET amount_minor = 1 WHERE transaction_id = 'bbbbbbbb-0000-0000-0000-000000000001';
$sql$, 'append-only');

SELECT pg_temp.expect_error('TEST 5b delete a ledger journal', $sql$
  DELETE FROM ledger_transactions WHERE id = 'bbbbbbbb-0000-0000-0000-000000000001';
$sql$, 'append-only');

SELECT pg_temp.expect_error('TEST 5c mix test and live accounts in one journal', $sql$
  INSERT INTO ledger_transactions (id, type, description, currency, livemode, source_type, source_id, idempotency_key)
  VALUES ('bbbbbbbb-0000-0000-0000-00000000005c', 'adjustment', 'mixed', 'GHS', true, 'manual', gen_random_uuid(), 'mixed:5c');
  INSERT INTO ledger_entries (transaction_id, account_id, direction, amount_minor) VALUES
    ('bbbbbbbb-0000-0000-0000-00000000005c', 'aaaaaaaa-0000-0000-0000-000000000003', 'debit', 100),
    ('bbbbbbbb-0000-0000-0000-00000000005c', 'aaaaaaaa-0000-0000-0000-000000000004', 'credit', 100);
$sql$, 'mixes currencies or test/live');

-- ---------------------------------------------------------------- TEST 6 payment state machine
INSERT INTO payments (id, reference, organization_id, livemode, amount_minor, currency, rail, channel)
VALUES ('cccccccc-0000-0000-0000-000000000001', 'SK-TEST-0001', '11111111-1111-1111-1111-111111111111', true, 24500, 'GHS', 'mtn_momo', 'checkout');
UPDATE payments SET status = 'pending'   WHERE reference = 'SK-TEST-0001';
UPDATE payments SET status = 'succeeded' WHERE reference = 'SK-TEST-0001';
SELECT pg_temp.check('TEST 6a legal path initiated -> pending -> succeeded',
  (SELECT status = 'succeeded' AND succeeded_at IS NOT NULL FROM payments WHERE reference = 'SK-TEST-0001'),
  'payment should be succeeded with succeeded_at set');
SELECT pg_temp.check('TEST 6b full status history recorded',
  (SELECT string_agg(COALESCE(from_status::text, '-') || '>' || to_status::text, ',' ORDER BY id)
     FROM payment_status_history WHERE payment_id = 'cccccccc-0000-0000-0000-000000000001')
  = '->initiated,initiated>pending,pending>succeeded',
  'history should be ->initiated, initiated>pending, pending>succeeded');
SELECT pg_temp.expect_error('TEST 6c illegal succeeded -> pending', $sql$
  UPDATE payments SET status = 'pending' WHERE reference = 'SK-TEST-0001';
$sql$, 'illegal status change');

-- ---------------------------------------------------------------- TEST 7
SELECT pg_temp.expect_error('TEST 7 refunded more than paid (column check)', $sql$
  UPDATE payments SET refunded_minor = 30000 WHERE reference = 'SK-TEST-0001';
$sql$, 'check constraint');

-- ---------------------------------------------------------------- TEST 8
SELECT pg_temp.check('TEST 8 available balance view',
  (SELECT available_minor FROM account_available_balances WHERE account_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 24010,
  'available should equal balance (24010) with no holds');

INSERT INTO fund_holds (account_id, amount_minor, reason, source_type, source_id)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 4000, 'test hold', 'payout', gen_random_uuid());
SELECT pg_temp.check('TEST 8b holds reduce available balance',
  (SELECT available_minor FROM account_available_balances WHERE account_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 20010,
  'available should be 24010 - 4000 = 20010');
UPDATE fund_holds SET released_at = now() WHERE reason = 'test hold';

-- ---------------------------------------------------------------- TEST 9
BEGIN;
INSERT INTO ledger_transactions (id, type, description, currency, livemode, source_type, source_id, idempotency_key)
VALUES ('bbbbbbbb-0000-0000-0000-000000000009', 'adjustment', 'order test', 'GHS', true, 'manual', gen_random_uuid(), 'order:9');
INSERT INTO ledger_entries (transaction_id, account_id, direction, amount_minor) VALUES
  ('bbbbbbbb-0000-0000-0000-000000000009', 'aaaaaaaa-0000-0000-0000-000000000001', 'debit',  30000),
  ('bbbbbbbb-0000-0000-0000-000000000009', 'aaaaaaaa-0000-0000-0000-000000000001', 'credit', 10000),
  ('bbbbbbbb-0000-0000-0000-000000000009', 'aaaaaaaa-0000-0000-0000-000000000002', 'credit', 20000);
COMMIT;
SELECT pg_temp.check('TEST 9 line order inside a journal does not matter',
  (SELECT balance_minor FROM ledger_balances WHERE account_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 4010,
  'merchant should end at 4010');

-- ---------------------------------------------------------------- TEST 10-11
SELECT pg_temp.expect_error('TEST 10 journal header with no lines', $sql$
  INSERT INTO ledger_transactions (type, description, currency, livemode, source_type, source_id, idempotency_key)
  VALUES ('adjustment', 'empty', 'GHS', true, 'manual', gen_random_uuid(), 'empty:10');
$sql$, 'fewer than two lines');

BEGIN;
INSERT INTO ledger_transactions (id, type, description, currency, livemode, source_type, source_id, idempotency_key, reverses_id)
VALUES ('bbbbbbbb-0000-0000-0000-000000000011', 'adjustment', 'reverse order test', 'GHS', true, 'manual', gen_random_uuid(), 'rev:9:a', 'bbbbbbbb-0000-0000-0000-000000000009');
INSERT INTO ledger_entries (transaction_id, account_id, direction, amount_minor) VALUES
  ('bbbbbbbb-0000-0000-0000-000000000011', 'aaaaaaaa-0000-0000-0000-000000000002', 'debit',  20000),
  ('bbbbbbbb-0000-0000-0000-000000000011', 'aaaaaaaa-0000-0000-0000-000000000001', 'credit', 20000);
COMMIT;
SELECT pg_temp.check('TEST 11a first reversal posts',
  (SELECT balance_minor FROM ledger_balances WHERE account_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 24010,
  'merchant should be back at 24010');
SELECT pg_temp.expect_error('TEST 11b second reversal of the same journal', $sql$
  INSERT INTO ledger_transactions (type, description, currency, livemode, source_type, source_id, idempotency_key, reverses_id)
  VALUES ('adjustment', 'reverse again', 'GHS', true, 'manual', gen_random_uuid(), 'rev:9:b', 'bbbbbbbb-0000-0000-0000-000000000009');
$sql$, 'duplicate key');

-- ---------------------------------------------------------------- TEST 12-14 refunds
INSERT INTO refunds (reference, payment_id, amount_minor, currency) VALUES ('RF-1', 'cccccccc-0000-0000-0000-000000000001', 20000, 'GHS');
SELECT pg_temp.expect_error('TEST 12a refunds over the amount paid', $sql$
  INSERT INTO refunds (reference, payment_id, amount_minor, currency) VALUES ('RF-2', 'cccccccc-0000-0000-0000-000000000001', 5000, 'GHS');
$sql$, 'only 24500 was paid');
UPDATE refunds SET status = 'succeeded' WHERE reference = 'RF-1';
SELECT pg_temp.check('TEST 12b succeeded refund updates the payment',
  (SELECT refunded_minor FROM payments WHERE reference = 'SK-TEST-0001') = 20000,
  'refunded_minor should be 20000');
SELECT pg_temp.expect_error('TEST 12c finished refund cannot change', $sql$
  UPDATE refunds SET status = 'failed' WHERE reference = 'RF-1';
$sql$, 'already succeeded');
SELECT pg_temp.expect_error('TEST 12d refund in another currency', $sql$
  INSERT INTO refunds (reference, payment_id, amount_minor, currency) VALUES ('RF-USD', 'cccccccc-0000-0000-0000-000000000001', 100, 'USD');
$sql$, 'does not match');

INSERT INTO payments (id, reference, organization_id, livemode, amount_minor, currency, rail, channel)
VALUES ('cccccccc-0000-0000-0000-000000000002', 'SK-TEST-0002', '11111111-1111-1111-1111-111111111111', true, 8650, 'GHS', 'telecel_cash', 'checkout');
SELECT pg_temp.expect_error('TEST 13 refund a payment that did not succeed', $sql$
  INSERT INTO refunds (reference, payment_id, amount_minor, currency) VALUES ('RF-3', 'cccccccc-0000-0000-0000-000000000002', 100, 'GHS');
$sql$, 'only succeeded payments');
SELECT pg_temp.check('TEST 14 creation logged in history',
  EXISTS (SELECT 1 FROM payment_status_history WHERE payment_id = 'cccccccc-0000-0000-0000-000000000002' AND from_status IS NULL AND to_status = 'initiated'),
  'new payment should have a created row in history');

-- ---------------------------------------------------------------- TEST 15-16 transfers
INSERT INTO users (id, full_name, phone_e164) VALUES ('eeeeeeee-0000-0000-0000-000000000001', 'Ama Serwaa Mensah', '+233244123456');
INSERT INTO ledger_accounts (id, owner_type, purpose, currency, livemode, normal_balance, name)
VALUES ('aaaaaaaa-0000-0000-0000-000000000010', 'wallet', 'available', 'GHS', true, 'credit', 'Ama wallet');
INSERT INTO wallets (id, user_id, ledger_account_id) VALUES ('ffffffff-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000010');

SELECT pg_temp.expect_error('TEST 15 p2p transfer with no recipient', $sql$
  INSERT INTO transfers (reference, kind, from_wallet_id, amount_minor, currency, initiated_by)
  VALUES ('SK-P2P-0001', 'p2p', 'ffffffff-0000-0000-0000-000000000001', 5000, 'GHS', 'eeeeeeee-0000-0000-0000-000000000001');
$sql$, 'check constraint');

INSERT INTO transfers (reference, kind, from_wallet_id, external_rail, external_account_e164, amount_minor, currency, initiated_by)
VALUES ('SK-EXT-0001', 'to_external_momo', 'ffffffff-0000-0000-0000-000000000001', 'at_money', '+233275530190', 5000, 'GHS', 'eeeeeeee-0000-0000-0000-000000000001');
SELECT pg_temp.check('TEST 16a valid send to external MoMo accepted',
  EXISTS (SELECT 1 FROM transfers WHERE reference = 'SK-EXT-0001' AND status = 'initiated'), 'transfer should exist');
SELECT pg_temp.expect_error('TEST 16b transfer jumps initiated -> reversed', $sql$
  UPDATE transfers SET status = 'reversed' WHERE reference = 'SK-EXT-0001';
$sql$, 'illegal status change');
SELECT pg_temp.expect_error('TEST 16c same user reuses an idempotency key', $sql$
  INSERT INTO transfers (reference, kind, from_wallet_id, external_rail, external_account_e164, amount_minor, currency, initiated_by, idempotency_key)
  VALUES ('SK-EXT-A', 'to_external_momo', 'ffffffff-0000-0000-0000-000000000001', 'at_money', '+233275530190', 100, 'GHS', 'eeeeeeee-0000-0000-0000-000000000001', 'k-1'),
         ('SK-EXT-B', 'to_external_momo', 'ffffffff-0000-0000-0000-000000000001', 'at_money', '+233275530190', 100, 'GHS', 'eeeeeeee-0000-0000-0000-000000000001', 'k-1');
$sql$, 'duplicate key');

-- ---------------------------------------------------------------- TEST 17-19 payouts & accounts
INSERT INTO settlement_accounts (id, organization_id, kind, bank_code, account_number_ciphertext, account_last4, is_default)
VALUES ('99999999-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'bank', 'GCB', '\x00', '4471', true);

SELECT pg_temp.expect_error('TEST 17 approve your own payout', $sql$
  INSERT INTO payouts (reference, organization_id, settlement_account_id, amount_minor, currency, requested_by, approved_by)
  VALUES ('PO-1', '11111111-1111-1111-1111-111111111111', '99999999-0000-0000-0000-000000000001', 1000, 'GHS',
          'eeeeeeee-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001');
$sql$, 'check constraint');

INSERT INTO payouts (reference, organization_id, settlement_account_id, amount_minor, currency)
VALUES ('PO-2', '11111111-1111-1111-1111-111111111111', '99999999-0000-0000-0000-000000000001', 1000, 'GHS');
SELECT pg_temp.expect_error('TEST 18 payout skips straight to paid', $sql$
  UPDATE payouts SET status = 'paid' WHERE reference = 'PO-2';
$sql$, 'illegal status change');
UPDATE payouts SET status = 'processing' WHERE reference = 'PO-2';
UPDATE payouts SET status = 'paid' WHERE reference = 'PO-2';
SELECT pg_temp.check('TEST 18b legal payout path sets paid_at',
  (SELECT status = 'paid' AND paid_at IS NOT NULL FROM payouts WHERE reference = 'PO-2'), 'payout should be paid with paid_at');

SELECT pg_temp.expect_error('TEST 19a MoMo payout account on a card rail', $sql$
  INSERT INTO settlement_accounts (organization_id, kind, rail, account_number_ciphertext, account_last4)
  VALUES ('11111111-1111-1111-1111-111111111111', 'mobile_money', 'card_visa', '\x00', '3456');
$sql$, 'check constraint');
SELECT pg_temp.expect_error('TEST 19b two default payout accounts', $sql$
  INSERT INTO settlement_accounts (organization_id, kind, bank_code, account_number_ciphertext, account_last4, is_default)
  VALUES ('11111111-1111-1111-1111-111111111111', 'bank', 'ECO', '\x00', '9999', true);
$sql$, 'duplicate key');

-- ---------------------------------------------------------------- TEST 20 whole-ledger integrity
SELECT pg_temp.check('TEST 20a all debits equal all credits',
  (SELECT SUM(amount_minor) FILTER (WHERE direction = 'debit') = SUM(amount_minor) FILTER (WHERE direction = 'credit') FROM ledger_entries),
  'total debits must equal total credits');
SELECT pg_temp.check('TEST 20b cached balances match the entries',
  NOT EXISTS (
    SELECT 1 FROM ledger_accounts a
    LEFT JOIN ledger_balances b ON b.account_id = a.id
    LEFT JOIN (
      SELECT e.account_id,
             SUM(CASE WHEN e.direction::text = a2.normal_balance::text THEN e.amount_minor ELSE -e.amount_minor END) AS s
        FROM ledger_entries e JOIN ledger_accounts a2 ON a2.id = e.account_id
       GROUP BY e.account_id) x ON x.account_id = a.id
    WHERE COALESCE(b.balance_minor, 0) <> COALESCE(x.s, 0)),
  'ledger_balances must equal the sum of entries for every account');

\echo 'ALL SCHEMA TESTS PASSED'
