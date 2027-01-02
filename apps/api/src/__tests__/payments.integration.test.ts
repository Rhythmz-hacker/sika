import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type pg from 'pg';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SandboxAggregatorAdapter } from '@sika/providers';
import { AppModule } from '../app.module.js';
import { loadConfig } from '../config.js';
import { PG_POOL } from '../database/database.module.js';
import { PaymentsService } from '../payments/payments.service.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

describe('PaymentsModule & SandboxAggregator (Phase 5 integration)', () => {
  let app: INestApplication;
  let pool: pg.Pool;
  let redis: Redis;
  let paymentsService: PaymentsService;
  const callbackSecret = loadConfig().sandboxCallbackSecret;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    await app.init();

    pool = moduleRef.get(PG_POOL);
    redis = moduleRef.get(REDIS_CLIENT);
    paymentsService = moduleRef.get(PaymentsService);
  });

  beforeEach(async () => {
    await redis.flushdb();
  });

  afterAll(async () => {
    await app.close();
  });

  async function setupMerchantWithTestKey(label: string) {
    const email = `${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@sika.gh`;
    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: `Pay ${label}`, email, password: 'Password123!' })
      .expect(201);
    const token = reg.body.tokens.accessToken as string;

    const org = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${token}`)
      .send({ type: 'merchant', displayName: `PayOrg ${label}` })
      .expect(201);
    const orgId = org.body.id as string;

    const key = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${token}`)
      .send({ livemode: false })
      .expect(201);

    return { token, orgId, skTest: key.body.secretKey as string };
  }

  async function assertLedgerBalanced() {
    const res = await pool.query(
      `SELECT
         COALESCE(SUM(amount_minor) FILTER (WHERE direction = 'debit'), 0) AS debits,
         COALESCE(SUM(amount_minor) FILTER (WHERE direction = 'credit'), 0) AS credits
       FROM sika.ledger_entries`,
    );
    expect(res.rows[0]!.debits).toBe(res.rows[0]!.credits);
  }

  it('creates pending payment with name lookup & fee rounding, and posts one balanced journal on signed callback', async () => {
    const { orgId, skTest } = await setupMerchantWithTestKey('success');

    // Pre-payment name lookup
    const nameRes = await request(app.getHttpServer())
      .post('/v1/payments/resolve-name')
      .set('Authorization', `Bearer ${skTest}`)
      .send({ rail: 'mtn_momo', phone: '0244123456' })
      .expect(200);
    expect(nameRes.body.phoneE164).toBe('+233244123456');
    expect(nameRes.body.resolvedName).toBeTruthy();

    // 10000 pesewas (₵100.00) @ 195 bps = 195 pesewas fee, 9805 net
    const payRes = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'pay-succ-1')
      .send({
        amountMinor: 10000,
        currency: 'GHS',
        rail: 'mtn_momo',
        payerPhone: '0244123456',
        merchantReference: 'ORD-1001',
      })
      .expect(201);

    expect(payRes.body.status).toBe('pending');
    expect(payRes.body.amountMinor).toBe('10000');
    expect(payRes.body.feeMinor).toBe('195');
    expect(payRes.body.netMinor).toBe('9805');
    expect(payRes.body.payerPhoneE164).toBe('+233244123456');
    expect(payRes.body.payerNameResolved).toBeTruthy();
    expect(payRes.body.livemode).toBe(false);

    const cbBody = {
      providerReference: payRes.body.providerReference,
      status: 'succeeded',
      amountMinor: 10000,
    };
    const sig = SandboxAggregatorAdapter.signCallbackBody(cbBody, callbackSecret);

    await request(app.getHttpServer())
      .post('/v1/callbacks/sandbox_aggregator')
      .set('x-sika-sandbox-signature', sig)
      .send(cbBody)
      .expect(200);

    await paymentsService.flushPendingCallbacks();

    const after = await request(app.getHttpServer())
      .get(`/v1/payments/${payRes.body.reference as string}`)
      .set('Authorization', `Bearer ${skTest}`)
      .expect(200);
    expect(after.body.status).toBe('succeeded');

    // Merchant pending balance = 9805
    const bal = await pool.query(
      `SELECT balance_minor FROM sika.account_available_balances
       WHERE owner_type = 'organization' AND owner_id = $1 AND purpose = 'pending' AND livemode = false`,
      [orgId],
    );
    expect(bal.rows[0]!.balance_minor).toBe('9805');
    await assertLedgerBalanced();
  });

  it('rounds fees half-up to nearest pesewa and applies min & cap from pricing_rules', async () => {
    const { skTest } = await setupMerchantWithTestKey('fee-round');

    // 25 pesewas @ 195 bps = 0.4875 -> rounds to 0 -> clamped to min_minor (10)
    const small = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'fee-min-1')
      .send({ amountMinor: 25, rail: 'mtn_momo', payerPhone: '0244123456' })
      .expect(201);
    expect(small.body.feeMinor).toBe('10');
    expect(small.body.netMinor).toBe('15');

    // 2565 pesewas @ 195 bps = 500175 / 10000 = 50.0175 -> 50; 2590 @ 195 bps = 505050 / 10000 = 50.505 -> 51
    const halfUp = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'fee-halfup-1')
      .send({ amountMinor: 2590, rail: 'mtn_momo', payerPhone: '0244123457' })
      .expect(201);
    expect(halfUp.body.feeMinor).toBe('51');
    expect(halfUp.body.netMinor).toBe('2539');

    // 2000000 pesewas (₵20,000) @ 195 bps = 39000 -> capped at cap_minor (20000 = ₵200)
    const capped = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'fee-cap-1')
      .send({ amountMinor: 2000000, rail: 'mtn_momo', payerPhone: '0244123458' })
      .expect(201);
    expect(capped.body.feeMinor).toBe('20000');
    expect(capped.body.netMinor).toBe('1980000');
  });

  it('handles synchronous provider decline without posting money', async () => {
    const { orgId, skTest } = await setupMerchantWithTestKey('decline');

    const res = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'pay-dec-1')
      .send({ amountMinor: 5000, rail: 'mtn_momo', payerPhone: '0244120000' })
      .expect(201);

    expect(res.body.status).toBe('failed');
    expect(res.body.failureCode).toBe('declined');

    const bal = await pool.query(
      `SELECT balance_minor FROM sika.account_available_balances
       WHERE owner_type = 'organization' AND owner_id = $1 AND purpose = 'pending' AND livemode = false`,
      [orgId],
    );
    expect(bal.rows[0]!.balance_minor).toBe('0');
    await assertLedgerBalanced();
  });

  it('expires timed-out payments and allows a late success callback to move expired -> succeeded once', async () => {
    const { orgId, skTest } = await setupMerchantWithTestKey('late-cb');

    const payRes = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'pay-exp-1')
      .send({ amountMinor: 8000, rail: 'telecel_cash', payerPhone: '0204129999' })
      .expect(201);
    expect(payRes.body.status).toBe('pending');

    // Force timeout expiry
    await pool.query(`UPDATE sika.payments SET expires_at = now() - interval '1 minute' WHERE id = $1`, [
      payRes.body.id,
    ]);
    const expiredCount = await paymentsService.expireTimedOutPayments();
    expect(expiredCount).toBeGreaterThanOrEqual(1);

    const expiredPay = await request(app.getHttpServer())
      .get(`/v1/payments/${payRes.body.reference as string}`)
      .set('Authorization', `Bearer ${skTest}`)
      .expect(200);
    expect(expiredPay.body.status).toBe('expired');

    // Late success callback arrives after expiry
    const cbBody = {
      providerReference: payRes.body.providerReference,
      status: 'succeeded',
      amountMinor: 8000,
    };
    const sig = SandboxAggregatorAdapter.signCallbackBody(cbBody, callbackSecret);

    await request(app.getHttpServer())
      .post('/v1/callbacks/sandbox_aggregator')
      .set('x-sika-sandbox-signature', sig)
      .send(cbBody)
      .expect(200);

    await paymentsService.flushPendingCallbacks();

    const finalPay = await request(app.getHttpServer())
      .get(`/v1/payments/${payRes.body.reference as string}`)
      .set('Authorization', `Bearer ${skTest}`)
      .expect(200);
    expect(finalPay.body.status).toBe('succeeded');

    // Net = 8000 - round(8000 * 195 / 10000 = 156) = 7844
    const bal = await pool.query(
      `SELECT balance_minor FROM sika.account_available_balances
       WHERE owner_type = 'organization' AND owner_id = $1 AND purpose = 'pending' AND livemode = false`,
      [orgId],
    );
    expect(bal.rows[0]!.balance_minor).toBe('7844');
    await assertLedgerBalanced();
  });

  it('ignores duplicate callbacks so money is never posted twice', async () => {
    const { orgId, skTest } = await setupMerchantWithTestKey('dup-cb');

    const payRes = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'pay-dup-1')
      .send({ amountMinor: 10000, rail: 'at_money', payerPhone: '0274123456' })
      .expect(201);

    const cbBody = {
      providerReference: payRes.body.providerReference,
      status: 'succeeded',
      amountMinor: 10000,
    };
    const sig = SandboxAggregatorAdapter.signCallbackBody(cbBody, callbackSecret);

    await request(app.getHttpServer())
      .post('/v1/callbacks/sandbox_aggregator')
      .set('x-sika-sandbox-signature', sig)
      .send(cbBody)
      .expect(200);
    await request(app.getHttpServer())
      .post('/v1/callbacks/sandbox_aggregator')
      .set('x-sika-sandbox-signature', sig)
      .send(cbBody)
      .expect(200);

    await paymentsService.flushPendingCallbacks();

    const bal = await pool.query(
      `SELECT balance_minor FROM sika.account_available_balances
       WHERE owner_type = 'organization' AND owner_id = $1 AND purpose = 'pending' AND livemode = false`,
      [orgId],
    );
    expect(bal.rows[0]!.balance_minor).toBe('9805');

    const txns = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM sika.ledger_transactions WHERE source_id = $1`,
      [payRes.body.id],
    );
    expect(txns.rows[0]!.cnt).toBe(1);
    await assertLedgerBalanced();
  });

  it('rejects bad callback signatures while still storing the raw callback', async () => {
    const badRef = `SBX-BAD-SIG-${Date.now()}`;
    const cbBody = { providerReference: badRef, status: 'succeeded' };

    await request(app.getHttpServer())
      .post('/v1/callbacks/sandbox_aggregator')
      .set('x-sika-sandbox-signature', '0'.repeat(64))
      .send(cbBody)
      .expect(400);

    const stored = await pool.query(
      `SELECT signature_valid FROM sika.provider_callbacks WHERE provider_reference = $1`,
      [badRef],
    );
    expect(stored.rowCount).toBe(1);
    expect(stored.rows[0]!.signature_valid).toBe(false);
  });

  it('prevents test keys from creating or reading live payments and rejects raw card numbers', async () => {
    const { token, orgId, skTest } = await setupMerchantWithTestKey('live-iso');

    // Test key always creates livemode=false payment
    const testPay = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'pay-iso-1')
      .send({ amountMinor: 5000, rail: 'mtn_momo', payerPhone: '0244123456' })
      .expect(201);
    expect(testPay.body.livemode).toBe(false);

    // Raw card number / CVV is rejected
    await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'pay-pci-1')
      .send({ amountMinor: 5000, rail: 'card_visa', cardNumber: '4111111111111111', cvv: '123' })
      .expect(400);

    // Promote org to live, create a live payment in DB, verify sk_test_ cannot read it
    await pool.query(`UPDATE sika.organizations SET status = 'live' WHERE id = $1`, [orgId]);
    const liveKey = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${token}`)
      .send({ livemode: true })
      .expect(201);

    const livePay = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${liveKey.body.secretKey as string}`)
      .set('Idempotency-Key', 'pay-live-1')
      .send({ amountMinor: 5000, rail: 'card_visa', cardToken: 'tok_visa_4242' })
      .expect(201);
    expect(livePay.body.livemode).toBe(true);

    // Test key cannot read live payment
    await request(app.getHttpServer())
      .get(`/v1/payments/${livePay.body.reference as string}`)
      .set('Authorization', `Bearer ${skTest}`)
      .expect(404);
  });

  it('processes refunds on succeeded payments, posts balanced refund journal, and enforces DB refund limits', async () => {
    const { orgId, skTest } = await setupMerchantWithTestKey('refunds');

    const payRes = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'pay-rf-1')
      .send({ amountMinor: 10000, rail: 'mtn_momo', payerPhone: '0244123456' })
      .expect(201);

    // Cannot refund a pending payment (DB trigger blocks it)
    await request(app.getHttpServer())
      .post(`/v1/payments/${payRes.body.reference as string}/refunds`)
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'rf-pending-1')
      .send({ amountMinor: 1000 })
      .expect(422);

    // Succeed the payment via callback
    const cbBody = { providerReference: payRes.body.providerReference, status: 'succeeded' };
    const sig = SandboxAggregatorAdapter.signCallbackBody(cbBody, callbackSecret);
    await request(app.getHttpServer())
      .post('/v1/callbacks/sandbox_aggregator')
      .set('x-sika-sandbox-signature', sig)
      .send(cbBody)
      .expect(200);
    await paymentsService.flushPendingCallbacks();

    // Partial refund of 3000 pesewas succeeds
    const rfRes = await request(app.getHttpServer())
      .post(`/v1/payments/${payRes.body.reference as string}/refunds`)
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'rf-ok-1')
      .send({ amountMinor: 3000, reason: 'Customer returned item' })
      .expect(201);
    expect(rfRes.body.status).toBe('succeeded');
    expect(rfRes.body.amountMinor).toBe('3000');

    // Refunding another 8000 (total 11000 > 10000) is blocked by DB trigger
    await request(app.getHttpServer())
      .post(`/v1/payments/${payRes.body.reference as string}/refunds`)
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'rf-over-1')
      .send({ amountMinor: 8000 })
      .expect(422);

    // Merchant pending balance: 9805 - 3000 = 6805
    const bal = await pool.query(
      `SELECT balance_minor, available_minor FROM sika.account_available_balances
       WHERE owner_type = 'organization' AND owner_id = $1 AND purpose = 'pending' AND livemode = false`,
      [orgId],
    );
    expect(bal.rows[0]!.balance_minor).toBe('6805');
    expect(bal.rows[0]!.available_minor).toBe('6805');
    await assertLedgerBalanced();
  });

  it('rejects callback amount/currency mismatch, opens review case, alerts ops, and does not post money', async () => {
    const { orgId, skTest } = await setupMerchantWithTestKey('cb-mismatch');

    const payRes = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'pay-mm-1')
      .send({ amountMinor: 10000, currency: 'GHS', rail: 'mtn_momo', payerPhone: '0244123456' })
      .expect(201);

    const cbBody = {
      providerReference: payRes.body.providerReference,
      status: 'succeeded',
      amountMinor: 5000, // Mismatch: expected 10000
      currency: 'GHS',
    };
    const sig = SandboxAggregatorAdapter.signCallbackBody(cbBody, callbackSecret);

    const cbRes = await request(app.getHttpServer())
      .post('/v1/callbacks/sandbox_aggregator')
      .set('x-sika-sandbox-signature', sig)
      .send(cbBody)
      .expect(200);

    await paymentsService.flushPendingCallbacks();

    // Payment remains pending, balance remains 0
    const after = await request(app.getHttpServer())
      .get(`/v1/payments/${payRes.body.reference as string}`)
      .set('Authorization', `Bearer ${skTest}`)
      .expect(200);
    expect(after.body.status).toBe('pending');

    const bal = await pool.query(
      `SELECT balance_minor FROM sika.account_available_balances
       WHERE owner_type = 'organization' AND owner_id = $1 AND purpose = 'pending' AND livemode = false`,
      [orgId],
    );
    expect(bal.rows[0]!.balance_minor).toBe('0');

    const cbRow = await pool.query(
      `SELECT processing_error FROM sika.provider_callbacks WHERE id = $1`,
      [cbRes.body.callbackId],
    );
    expect(cbRow.rows[0]!.processing_error).toContain('Callback mismatch');

    const reviewRow = await pool.query(
      `SELECT rc.status FROM sika.review_cases rc
       JOIN sika.risk_assessments ra ON ra.id = rc.assessment_id
       WHERE ra.subject_id = $1`,
      [payRes.body.id],
    );
    expect(reviewRow.rowCount).toBe(1);
    expect(reviewRow.rows[0]!.status).toBe('open');

    const notifRow = await pool.query(
      `SELECT template FROM sika.notifications
       WHERE organization_id = $1 AND template = 'ops_callback_mismatch'`,
      [orgId],
    );
    expect(notifRow.rowCount).toBe(1);
    await assertLedgerBalanced();
  });

  it('stores and flags callback for unknown provider_reference without crashing', async () => {
    const unknownRef = `SBX-UNKNOWN-${Date.now()}`;
    const cbBody = { providerReference: unknownRef, status: 'succeeded', amountMinor: 1000 };
    const sig = SandboxAggregatorAdapter.signCallbackBody(cbBody, callbackSecret);

    const res = await request(app.getHttpServer())
      .post('/v1/callbacks/sandbox_aggregator')
      .set('x-sika-sandbox-signature', sig)
      .send(cbBody)
      .expect(200);

    await paymentsService.flushPendingCallbacks();

    const cbRow = await pool.query(
      `SELECT processing_error, processed_at FROM sika.provider_callbacks WHERE id = $1`,
      [res.body.callbackId],
    );
    expect(cbRow.rows[0]!.processed_at).not.toBeNull();
    expect(cbRow.rows[0]!.processing_error).toBe('payment_attempt not found');
  });

  it('releases fund_hold when provider refund fails, and rejects refund on insufficient merchant balance', async () => {
    const { orgId, skTest } = await setupMerchantWithTestKey('rf-fail-insuff');

    const payRes = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'pay-rf-fail-1')
      .send({ amountMinor: 10000, rail: 'mtn_momo', payerPhone: '0244123456' })
      .expect(201);

    const cbBody = { providerReference: payRes.body.providerReference, status: 'succeeded' };
    const sig = SandboxAggregatorAdapter.signCallbackBody(cbBody, callbackSecret);
    await request(app.getHttpServer())
      .post('/v1/callbacks/sandbox_aggregator')
      .set('x-sika-sandbox-signature', sig)
      .send(cbBody)
      .expect(200);
    await paymentsService.flushPendingCallbacks();

    // Provider refund failure -> refund failed, hold released, availableMinor restored to 9805
    const failRf = await request(app.getHttpServer())
      .post(`/v1/payments/${payRes.body.reference as string}/refunds`)
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'rf-fail-1')
      .send({ amountMinor: 5000, reason: '__fail_refund__' })
      .expect(201);
    expect(failRf.body.status).toBe('failed');

    const balAfterFail = await pool.query(
      `SELECT available_minor, held_minor FROM sika.account_available_balances
       WHERE owner_type = 'organization' AND owner_id = $1 AND purpose = 'pending' AND livemode = false`,
      [orgId],
    );
    expect(balAfterFail.rows[0]!.held_minor).toBe('0');
    expect(balAfterFail.rows[0]!.available_minor).toBe('9805');

    // Trying to refund 10000 when merchant only netted 9805 (after 195 fee) -> 422 Insufficient balance
    await request(app.getHttpServer())
      .post(`/v1/payments/${payRes.body.reference as string}/refunds`)
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'rf-insuff-1')
      .send({ amountMinor: 10000 })
      .expect(422);

    await assertLedgerBalanced();
  });

  it('automatically creates events for payment.succeeded, payment.failed, payment.expired, refund.succeeded, and refund.failed', async () => {
    const { orgId, skTest } = await setupMerchantWithTestKey('all-events');

    // 1. payment.succeeded + refund.failed + refund.succeeded
    const p1 = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'ev-p1')
      .send({ amountMinor: 10000, rail: 'mtn_momo', payerPhone: '0244123456' })
      .expect(201);
    const cb1 = { providerReference: p1.body.providerReference, status: 'succeeded' };
    await request(app.getHttpServer())
      .post('/v1/callbacks/sandbox_aggregator')
      .set('x-sika-sandbox-signature', SandboxAggregatorAdapter.signCallbackBody(cb1, callbackSecret))
      .send(cb1)
      .expect(200);
    await paymentsService.flushPendingCallbacks();

    await request(app.getHttpServer())
      .post(`/v1/payments/${p1.body.reference as string}/refunds`)
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'ev-rf-fail')
      .send({ amountMinor: 1000, reason: '__fail_refund__' })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/v1/payments/${p1.body.reference as string}/refunds`)
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'ev-rf-ok')
      .send({ amountMinor: 1000, reason: 'ok' })
      .expect(201);

    // 2. payment.failed
    await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'ev-p2-fail')
      .send({ amountMinor: 5000, rail: 'mtn_momo', payerPhone: '0244120000' })
      .expect(201);

    // 3. payment.expired
    const p3 = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'ev-p3-exp')
      .send({ amountMinor: 5000, rail: 'mtn_momo', payerPhone: '0244129999' })
      .expect(201);
    await pool.query(`UPDATE sika.payments SET expires_at = now() - interval '1 minute' WHERE id = $1`, [
      p3.body.id,
    ]);
    await paymentsService.expireTimedOutPayments();

    const evRes = await pool.query(
      `SELECT DISTINCT type FROM sika.events WHERE organization_id = $1`,
      [orgId],
    );
    const types = evRes.rows.map((r) => r.type as string).sort();
    expect(types).toEqual([
      'payment.expired',
      'payment.failed',
      'payment.succeeded',
      'refund.failed',
      'refund.succeeded',
    ]);
  });

  it('accepts late success callback after expiry, alerts Control, and auto-refunds if payment link is closed', async () => {
    const { orgId, skTest } = await setupMerchantWithTestKey('late-exp-refund');

    // Create a closed payment link
    const linkRes = await pool.query<{ id: string }>(
      `INSERT INTO sika.payment_links (organization_id, livemode, slug, title, amount_minor, active)
       VALUES ($1, false, $2, 'Closed Link', 10000, false)
       RETURNING id`,
      [orgId, `closed-${Date.now()}`],
    );

    const pRes = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', `late-exp-${Date.now()}`)
      .send({ amountMinor: 10000, rail: 'mtn_momo', payerPhone: '0244123456' })
      .expect(201);

    await pool.query(
      `UPDATE sika.payments SET payment_link_id = $1, expires_at = now() - interval '1 minute' WHERE id = $2`,
      [linkRes.rows[0]!.id, pRes.body.id],
    );
    await paymentsService.expireTimedOutPayments();

    // Late success callback arrives after expiry
    const cb = { providerReference: pRes.body.providerReference, status: 'succeeded' };
    await request(app.getHttpServer())
      .post('/v1/callbacks/sandbox_aggregator')
      .set('x-sika-sandbox-signature', SandboxAggregatorAdapter.signCallbackBody(cb, callbackSecret))
      .send(cb)
      .expect(200);
    await paymentsService.flushPendingCallbacks();

    // Payment moved expired -> succeeded, Control review case + alert created, and auto-refund issued
    const payRow = await pool.query(`SELECT status FROM sika.payments WHERE id = $1`, [pRes.body.id]);
    expect(payRow.rows[0]!.status).toBe('succeeded');

    const revRow = await pool.query(
      `SELECT 1 FROM sika.risk_assessments WHERE subject_id = $1 AND signals::text LIKE '%late_success_after_expiry%'`,
      [pRes.body.id],
    );
    expect(revRow.rowCount).toBe(1);

    const refRow = await pool.query(
      `SELECT status, reason FROM sika.refunds WHERE payment_id = $1`,
      [pRes.body.id],
    );
    expect(refRow.rows[0]!.status).toBe('succeeded');
    expect(refRow.rows[0]!.reason).toBe('late_success_closed_order');

    await assertLedgerBalanced();
  });
});
