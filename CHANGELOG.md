# Changelog

All notable changes to **Sika** are documented in this file.

## [v0.1.0] — 2026-12-22

Initial end-to-end release of the Sika payment aggregation platform for Ghana (monorepo: `apps/api`, `apps/worker`, `apps/web`, `apps/mobile`, `packages/*`).

### What's Included

- **Core Database & Double-Entry Ledger (`migrations/`, `packages/ledger`)**:
  - 74-table PostgreSQL schema (`sika_schema.sql`) with state-machine triggers, integer pesewas (`BIGINT`), least-privilege `sika_app` runtime role vs migration owner role, and `ledger_balances` atomic updates.
  - Balanced double-entry postings, fund holds, idempotent journals, reversals, and concurrency-safe row locking.
- **Auth, Organizations, KYC & Developer Platform (`apps/api`)**:
  - `+233` E.164 phone normalization, `argon2id` passwords and wallet PINs (5-attempt password lockout, separate 3-attempt PIN lockout), 15-minute access tokens, rotating hashed refresh tokens with reuse revocation, new-device SMS OTP challenge, and per-IP auth rate limiting.
  - Organization onboarding, RBAC (`owner`/`finance`/`viewer`), encrypted Ghana Card & settlement accounts, MinIO private KYC document uploads (magic-byte + 10 MB validation + short-lived signed URLs), `terms_acceptances`, and `risk_analyst` KYC approval.
  - Masked/hashed `pk_test_`/`pk_live_` & `sk_test_`/`sk_live_` API keys, `Idempotency-Key` enforcement (replay, `422` mismatch, `409` in-flight, 24h expiry), per-key rate limiting (`429` + `Retry-After`), `Request-Id`, and sanitized `api_request_logs`.
- **Payments, Disbursements, Webhooks & Ops (`packages/providers`, `apps/api`, `apps/worker`)**:
  - `PaymentProviderAdapter` + `SandboxAggregatorAdapter` supporting MTN MoMo, Telecel Cash, AT Money, and cards (`initiateCollection`, `initiateDisbursement`, `queryTransaction`, `initiateRefund`, signed callbacks).
  - Round-half-up pricing rules, signed provider callbacks with amount/currency verification, unified `available → payout_clearing → pool` (and `payout_clearing → available` reversal) money-out lifecycle, and BullMQ background jobs (callback sweeper, payment expiry, SSRF-protected HMAC-signed merchant webhooks with 3-day backoff, settlements with configurable new-merchant holds, 6-type reconciliation, daily `06:00 Africa/Accra` pool check, monthly partition creation, and daily `07:00 Africa/Accra` Susu due-date processing).
- **Web App (`apps/web`, `packages/ui`)**:
  - Marketing website, OpenAPI-generated developer portal with live sandbox test-number table, draft legal pages, contact form, SEO (`sitemap.xml`, `robots.txt`), 4-step merchant sign-up, `SameSite=Strict` cookie sessions, merchant dashboard (test-mode banner, payments, refunds, payouts, payment links, API keys, webhooks, team), and SMS-OTP-gated internal `/ops` console.
- **Consumer Wallet (`WalletModule` + `apps/mobile`)**:
  - Server-enforced `CONSUMER_WALLET_LIVE_ENABLED=false` licence gate, P2P (`@tag`/phone), external MoMo disbursements, callback-gated top-ups, withdrawals, signed QR codes, money requests, seeded billers, `wallet_tier_limits` (`max_balance`, `single_txn`, `daily_out`, `monthly_out` resetting in `Africa/Accra`), and Susu groups with rotating payouts, due-date SMS reminders, configurable grace period, and owed tracking.
  - Expo mobile app with the 5 core screens (`Home`, `Send`, `Confirm with PIN`, `Receive`, `Activity`), `SecureStore` token storage, biometric unlock, 5-minute background lock, and app-switcher balance masking.
- **Deployment (`infra/coolify/`, `DEPLOY.md`)**:
  - Multi-stage production Dockerfile, `/health` endpoint (Postgres + Redis), production secret safety checks, and Coolify VPS deployment setup.

### Known Gaps (Pre-Production)

- **Real aggregator integration**: Only `SandboxAggregatorAdapter` is wired; live licensed aggregator and direct telco/card acquirer adapters are not yet connected.
- **Real SMS & email delivery**: OTPs and notifications use the dev/test dispatcher stub rather than a live SMS/email provider.
- **Legal pages in draft**: Terms of Service and Privacy Policy pages are marked `"draft, needs legal review"`.
- **Consumer wallet live mode off**: `CONSUMER_WALLET_LIVE_ENABLED` remains `false` on the server until an e-money licence or licensed partner arrangement is active.
