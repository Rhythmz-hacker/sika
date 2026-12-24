-- Sika Control Step 5: Maker-checker manual ledger adjustments

CREATE TABLE IF NOT EXISTS sika.ledger_adjustment_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  debit_account_id uuid NOT NULL REFERENCES sika.ledger_accounts(id),
  credit_account_id uuid NOT NULL REFERENCES sika.ledger_accounts(id),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency character(3) NOT NULL DEFAULT 'GHS',
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by uuid NOT NULL REFERENCES sika.users(id),
  approved_by uuid REFERENCES sika.users(id),
  ledger_transaction_id uuid REFERENCES sika.ledger_transactions(id),
  rejection_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  CHECK (debit_account_id <> credit_account_id),
  CHECK (approved_by IS NULL OR approved_by <> requested_by)
);

CREATE INDEX IF NOT EXISTS ledger_adj_req_status_idx ON sika.ledger_adjustment_requests(status, created_at DESC);

GRANT SELECT, INSERT, UPDATE ON sika.ledger_adjustment_requests TO sika_app;
