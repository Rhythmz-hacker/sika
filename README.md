# Sika — Payment Aggregation Platform (Ghana)

Monorepo for Sika: payment gateway API, worker jobs, web dashboards, and consumer wallet.

## Architecture & Rules

- **Money**: Integer pesewas (`BIGINT`) everywhere. Never floats.
- **Ledger-first**: Every money movement posts a balanced double-entry journal in `sika.ledger_transactions` / `sika.ledger_entries`.
- **Database Roles**:
  - `sika` (`MIGRATION_DATABASE_URL`): schema owner used for running migrations (`pnpm db:migrate`) and the **monthly partition maintenance job** in `apps/worker` (creating/attaching monthly partitions on `api_request_logs` and `audit_logs`).
  - `sika_app` (`DATABASE_URL`): least-privilege runtime role (`SELECT`, `INSERT`, `UPDATE` on `sika` tables, plus `DELETE` **only** on `idempotency_keys` and `otp_challenges`). Cannot `DROP`, `ALTER`, or `TRUNCATE`.
- **Consumer Wallet**: Live-mode consumer wallet operations (`livemode=true`) remain disabled behind `CONSUMER_WALLET_LIVE_ENABLED=false` until e-money licensing is in place.

## Local Development

```bash
cp .env.example .env
docker compose up -d
pnpm install
pnpm db:migrate
pnpm build
pnpm test
```

## Schema Self-Check

```bash
createdb sika_schema_test
psql -d sika_schema_test -v ON_ERROR_STOP=1 -f migrations/0001_sika_schema.sql
psql -d sika_schema_test -v ON_ERROR_STOP=1 -f test_schema.sql
```
