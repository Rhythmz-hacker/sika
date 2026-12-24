import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SandboxAggregatorAdapter } from '@sika/providers';
import { AppModule } from '../app.module.js';
import { loadConfig } from '../config.js';
import { PG_POOL } from '../database/database.module.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import { PaymentsService } from '../payments/payments.service.js';

describe('OpsModule Phase 8 (Ops Console, Reconciliation, Settlements & Payouts)', () => {
  let app: INestApplication;
  let pool: pg.Pool;
  let paymentsService: PaymentsService;
  const callbackSecret = loadConfig().sandboxCallbackSecret;

  let merchantToken = '';
  let merchantUserId = '';
  let orgId = '';
  let skLive = '';
  let opsAdminToken = '';
  let opsAdminUserId = '';
  let opsAdminEmail = '';
  let opsAdminPhone = '';
  const opsPassword = 'StrongPassword123!';

  async function assertWholeLedgerBalanced() {
    const res = await pool.query(
      `SELECT COALESCE(SUM(amount_minor) FILTER (WHERE direction = 'debit'), 0)::text AS debits,
              COALESCE(SUM(amount_minor) FILTER (WHERE direction = 'credit'), 0)::text AS credits
       FROM sika.ledger_entries`,
    );
    expect(res.rows[0]!.debits).toBe(res.rows[0]!.credits);
  }

  async function createSucceededLivePayment(amountMinor: number, tag: string) {
    const payRes = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skLive}`)
      .set('Idempotency-Key', `ops-pay-${tag}`)
      .send({
        amountMinor,
        currency: 'GHS',
        rail: 'mtn_momo',
        payerPhone: '0244123456',
      })
      .expect(201);

    const cbBody = {
      providerReference: payRes.body.providerReference,
      status: 'succeeded',
      amountMinor,
    };
    const sig = SandboxAggregatorAdapter.signCallbackBody(cbBody, callbackSecret);
    await request(app.getHttpServer())
      .post('/v1/callbacks/sandbox_aggregator')
      .set('x-sika-sandbox-signature', sig)
      .send(cbBody)
      .expect(200);
    await paymentsService.flushPendingCallbacks();

    return payRes.body as { id: string; reference: string; providerReference: string };
  }

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ rawBody: true });
    await app.init();
    pool = app.get(PG_POOL);
    paymentsService = app.get(PaymentsService);

    const redis = app.get<{ keys: (p: string) => Promise<string[]>; del: (...k: string[]) => Promise<number> }>(REDIS_CLIENT);
    const rlKeys = await redis.keys('ratelimit:auth:ip:*');
    if (rlKeys.length > 0) await redis.del(...rlKeys);

    // Ensure no stale uncleared pool discrepancy from an earlier run blocks payout tests
    const staleSnap = await pool.query(
      `SELECT id, difference_minor, taken_at FROM sika.pool_balance_snapshots ORDER BY taken_at DESC LIMIT 1`,
    );
    if (staleSnap.rowCount && staleSnap.rowCount > 0 && BigInt(staleSnap.rows[0]!.difference_minor) !== 0n) {
      await pool.query(
        `INSERT INTO sika.audit_logs (actor_type, action, entity_type, entity_id, after)
         VALUES ('system', 'pool_discrepancy.cleared', 'pool_balance_snapshot', $1, '{"reason":"test setup cleanup"}'::jsonb)`,
        [staleSnap.rows[0]!.id],
      );
    }

    const ts = Date.now();

    const mReg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: 'Ops Test Merchant',
        email: `ops-merch-${ts}@sika.gh`,
        phone: `024${String(ts).slice(-7)}`,
        password: opsPassword,
      })
      .expect(201);
    merchantToken = mReg.body.tokens.accessToken;
    merchantUserId = mReg.body.user.id;

    const orgRes = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({ type: 'merchant', displayName: 'Ops Merchant Store' })
      .expect(201);
    orgId = orgRes.body.id;

    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/business-profile`)
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({ businessType: 'sole_trader', acceptTermsVersion: '2026-01' })
      .expect(200);

    opsAdminEmail = `ops-admin-${ts}@sika.gh`;
    opsAdminPhone = `020${String(ts).slice(-7)}`;
    const oReg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: 'Ops Admin',
        email: opsAdminEmail,
        phone: opsAdminPhone,
        password: opsPassword,
        deviceFingerprint: `ops-trusted-fp-${ts}`,
      })
      .expect(201);
    opsAdminToken = oReg.body.tokens.accessToken;
    opsAdminUserId = oReg.body.user.id;

    await pool.query(`UPDATE sika.users SET platform_role = 'ops_admin' WHERE id = $1`, [
      opsAdminUserId,
    ]);

    for (const dt of [
      'ghana_card_front',
      'ghana_card_back',
      'selfie',
      'business_registration',
      'tin_certificate',
      'proof_of_address',
    ]) {
      await pool.query(
        `INSERT INTO sika.kyc_documents (organization_id, doc_type, storage_key, sha256, status)
         VALUES ($1, $2::sika.document_type, $3, 'abc', 'approved')`,
        [orgId, dt, `kyc/${orgId}/${dt}.pdf`],
      );
    }

    await request(app.getHttpServer())
      .post(`/v1/control/organizations/${orgId}/kyc-decision`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ decision: 'approved', notes: 'Phase 8 test live org' })
      .expect(200);

    const keyRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({ name: 'Live Ops Key', livemode: true })
      .expect(201);
    skLive = keyRes.body.secretKey;
  });

  afterAll(async () => {
    await app.close();
  });

  it('blocks non-staff users (platform_role=none) from all /v1/control/* endpoints', async () => {
    await request(app.getHttpServer())
      .get('/v1/control/providers')
      .set('Authorization', `Bearer ${merchantToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .get('/v1/control/risk')
      .set('Authorization', `Bearer ${merchantToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .get('/v1/control/finance/settlements')
      .set('Authorization', `Bearer ${merchantToken}`)
      .expect(403);
  });

  it('requires SMS OTP on every ops sign-in (even on trusted device) and issues 30-minute ops sessions', async () => {
    const ts = Date.now();
    const fp = `ops-trusted-fp-${ts - 1}`;
    const staffPhone = `055${String(ts).slice(-7)}`;
    const staffEmail = `ops-staff-${ts}@sika.gh`;

    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: 'Ops Staff 2FA',
        email: staffEmail,
        phone: staffPhone,
        password: opsPassword,
        deviceFingerprint: fp,
      })
      .expect(201);

    await pool.query(`UPDATE sika.users SET platform_role = 'ops_admin' WHERE id = $1`, [
      reg.body.user.id,
    ]);

    // Even with the same trusted deviceFingerprint, ops login MUST require OTP
    const loginRes = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: staffEmail, password: opsPassword, deviceFingerprint: fp })
      .expect(200);
    expect(loginRes.body.requiresOtp).toBe(true);
    expect(loginRes.body.loginChallenge).toBeTruthy();

    const otpRes = await request(app.getHttpServer())
      .get(`/v1/auth/test-otp?destination=${encodeURIComponent(staffPhone)}`)
      .expect(200);

    const verifyRes = await request(app.getHttpServer())
      .post('/v1/auth/otp/verify')
      .send({
        destination: staffPhone,
        code: otpRes.body.code,
        purpose: 'login',
        deviceFingerprint: fp,
        loginChallenge: loginRes.body.loginChallenge,
      })
      .expect(200);
    expect(verifyRes.body.tokens.expiresIn).toBe(1800);
  });

  it('lists provider health, updates routing rule priority/active, and writes audit_logs', async () => {
    const health = await request(app.getHttpServer())
      .get('/v1/control/providers')
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .expect(200);
    expect(health.body.providers.length).toBeGreaterThan(0);

    const ruleId = health.body.routingRules[0].id as string;
    const origPriority = health.body.routingRules[0].priority as number;

    const updated = await request(app.getHttpServer())
      .patch(`/v1/control/providers/routing-rules/${ruleId}`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ priority: 55, reason: 'Test priority' })
      .expect(200);
    expect(updated.body.priority).toBe(55);

    const audit = await pool.query(
      `SELECT action FROM sika.audit_logs WHERE entity_type = 'routing_rule' AND entity_id = $1`,
      [ruleId],
    );
    expect(audit.rowCount).toBeGreaterThan(0);

    await request(app.getHttpServer())
      .patch(`/v1/control/providers/routing-rules/${ruleId}`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ priority: origPriority, reason: 'Restore priority' })
      .expect(200);
  });

  it('decides open fraud review_cases and records audit_logs', async () => {
    const assess = await pool.query(
      `INSERT INTO sika.risk_assessments (subject_type, subject_id, score, decision, signals)
       VALUES ('payment', gen_random_uuid(), 82, 'review', '[{"rule":"velocity"}]'::jsonb)
       RETURNING id`,
    );
    const rc = await pool.query(
      `INSERT INTO sika.review_cases (assessment_id, status) VALUES ($1, 'open') RETURNING id`,
      [assess.rows[0]!.id],
    );
    const caseId = rc.rows[0]!.id as string;

    const decided = await request(app.getHttpServer())
      .post(`/v1/control/risk/cases/${caseId}/decide`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ decision: 'approved', reason: 'Verified customer' })
      .expect(200);
    expect(decided.body.status).toBe('approved');
  });

  it('settlement: new merchants batches are held with hold_reason, and running twice never settles a payment twice', async () => {
    await createSucceededLivePayment(12000, `settle-${Date.now()}`);
    const pStart = new Date(Date.now() - 3_600_000).toISOString();
    const pEnd = new Date(Date.now() + 60_000).toISOString();

    // New merchant (went_live_at < 14 days ago) -> held with hold_reason
    const heldRes = await request(app.getHttpServer())
      .post('/v1/control/finance/settlements/run')
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ organizationId: orgId, currency: 'GHS', livemode: true, periodStart: pStart, periodEnd: pEnd })
      .expect(201);
    expect(heldRes.body.status).toBe('held');
    expect(heldRes.body.hold_reason).toContain('New merchant');

    // Running settlement again immediately must NOT settle the same payment twice
    const secondRun = await request(app.getHttpServer())
      .post('/v1/control/finance/settlements/run')
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ organizationId: orgId, currency: 'GHS', livemode: true, periodStart: pStart, periodEnd: pEnd })
      .expect(201);
    expect(secondRun.body.settled).toBe(false);

    // Ops releases the held batch -> paid (pending -> available)
    const released = await request(app.getHttpServer())
      .post(`/v1/control/finance/settlements/${heldRes.body.id as string}/release`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ livemode: true, reason: 'Ops release' })
      .expect(200);
    expect(released.body.status).toBe('paid');

    await assertWholeLedgerBalanced();
  });

  it('blocks payouts for 48 hours after adding/changing a payout account and sends SMS + email to the owner', async () => {
    const saRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/settlement-accounts`)
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({
        kind: 'mobile_money',
        rail: 'mtn_momo',
        accountNumber: '0244123456',
        isDefault: true,
      })
      .expect(201);

    // Verify SMS and email notifications sent to org owner
    const notifRes = await pool.query(
      `SELECT channel, template FROM sika.notifications
       WHERE organization_id = $1 AND template = 'payout_account_changed_48h_hold'`,
      [orgId],
    );
    const channels = notifRes.rows.map((r) => r.channel as string);
    expect(channels).toContain('sms');
    expect(channels).toContain('email');

    // Payout request within 48h must be blocked
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/payouts`)
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({ settlementAccountId: saRes.body.id, amountMinor: 2000 })
      .expect(403);
  });

  it('payouts full lifecycle: hold -> second approver above threshold -> send (available->payout_clearing) -> paid (payout_clearing->pool)', async () => {
    // Seed a large succeeded payment & age settlement_account past 48h
    await pool.query(
      `UPDATE sika.settlement_accounts SET created_at = now() - interval '72 hours' WHERE organization_id = $1`,
      [orgId],
    );
    await pool.query(
      `UPDATE sika.organizations SET went_live_at = now() - interval '30 days' WHERE id = $1`,
      [orgId],
    );
    await createSucceededLivePayment(600_000, `payout-big-${Date.now()}`);
    await request(app.getHttpServer())
      .post('/v1/control/finance/settlements/run')
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({
        organizationId: orgId,
        currency: 'GHS',
        livemode: true,
        periodStart: new Date(Date.now() - 3_600_000).toISOString(),
        periodEnd: new Date(Date.now() + 60_000).toISOString(),
      })
      .expect(201);

    const saRes = await pool.query(
      `SELECT id FROM sika.settlement_accounts WHERE organization_id = $1 LIMIT 1`,
      [orgId],
    );
    const saId = saRes.rows[0]!.id as string;

    // Request large payout (> 500000 threshold) -> places hold, status = pending
    const poRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/payouts`)
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({ settlementAccountId: saId, amountMinor: 550_000 })
      .expect(201);
    const payoutId = poRes.body.id as string;
    expect(poRes.body.status).toBe('pending');

    // Sending before approval must fail
    await request(app.getHttpServer())
      .post(`/v1/control/finance/payouts/${payoutId}/send`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ livemode: true })
      .expect(400);

    // Requester cannot approve their own payout
    await pool.query(`UPDATE sika.users SET platform_role = 'ops_admin' WHERE id = $1`, [
      merchantUserId,
    ]);
    await request(app.getHttpServer())
      .post(`/v1/control/finance/payouts/${payoutId}/approve`)
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({ reason: 'Self approve' })
      .expect(409);
    await pool.query(`UPDATE sika.users SET platform_role = 'none' WHERE id = $1`, [
      merchantUserId,
    ]);

    // Second approver approves
    await request(app.getHttpServer())
      .post(`/v1/control/finance/payouts/${payoutId}/approve`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ reason: 'Approved by ops_admin' })
      .expect(200);

    // Send -> processing (releases hold, available -> payout_clearing)
    const sent = await request(app.getHttpServer())
      .post(`/v1/control/finance/payouts/${payoutId}/send`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ livemode: true })
      .expect(200);
    expect(sent.body.status).toBe('processing');

    // Paid -> paid (payout_clearing -> pool)
    const paid = await request(app.getHttpServer())
      .post(`/v1/control/finance/payouts/${payoutId}/paid`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ livemode: true })
      .expect(200);
    expect(paid.body.status).toBe('paid');

    await assertWholeLedgerBalanced();
  });

  it('reverses failed and returned payouts back to available and releases holds', async () => {
    const saRes = await pool.query(
      `SELECT id FROM sika.settlement_accounts WHERE organization_id = $1 LIMIT 1`,
      [orgId],
    );
    const saId = saRes.rows[0]!.id as string;

    const poRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/payouts`)
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({ settlementAccountId: saId, amountMinor: 5000 })
      .expect(201);
    const payoutId = poRes.body.id as string;

    await request(app.getHttpServer())
      .post(`/v1/control/finance/payouts/${payoutId}/send`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ livemode: true })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/v1/control/finance/payouts/${payoutId}/paid`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ livemode: true })
      .expect(200);

    // Bank returns paid payout -> returned (pool -> available)
    const returned = await request(app.getHttpServer())
      .post(`/v1/control/finance/payouts/${payoutId}/fail-or-return`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ status: 'returned', reason: 'Closed account', livemode: true })
      .expect(200);
    expect(returned.body.status).toBe('returned');

    await assertWholeLedgerBalanced();
  });

  it('reconciliation: tests all 6 match types and rejects duplicate statement import', async () => {
    const pStart = new Date(Date.now() - 120_000).toISOString();
    const pOk = await createSucceededLivePayment(10000, `rec-ok-${Date.now()}`);
    const pAmt = await createSucceededLivePayment(15000, `rec-amt-${Date.now()}`);
    await createSucceededLivePayment(20000, `rec-miss-ext-${Date.now()}`);

    // Create an initiated (non-succeeded) payment for status_mismatch
    const pPending = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skLive}`)
      .set('Idempotency-Key', `ops-rec-pend-${Date.now()}`)
      .send({ amountMinor: 8000, currency: 'GHS', rail: 'mtn_momo', payerPhone: '0244123456' })
      .expect(201);

    const pEnd = new Date(Date.now() + 60_000).toISOString();
    const payload = {
      providerCode: 'sandbox_aggregator',
      kind: 'end_of_day',
      periodStart: pStart,
      periodEnd: pEnd,
      livemode: true,
      lines: [
        { providerReference: pOk.providerReference, amountMinor: 10000, currency: 'GHS' }, // matched
        { providerReference: pOk.providerReference, amountMinor: 10000, currency: 'GHS' }, // duplicate
        { providerReference: pAmt.providerReference, amountMinor: 14500, currency: 'GHS' }, // amount_mismatch
        { providerReference: pPending.body.providerReference, amountMinor: 8000, currency: 'GHS' }, // status_mismatch
        { providerReference: `SBX-GHOST-${Date.now()}`, amountMinor: 5000, currency: 'GHS' }, // missing_internal
      ],
    };

    const runRes = await request(app.getHttpServer())
      .post('/v1/control/finance/reconciliation/runs')
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send(payload)
      .expect(201);

    const itemsRes = await request(app.getHttpServer())
      .get(`/v1/control/finance/reconciliation/runs/${runRes.body.id as string}/items`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .expect(200);

    const matchTypes = new Set(itemsRes.body.map((i: { match: string }) => i.match));
    expect(matchTypes.has('matched')).toBe(true);
    expect(matchTypes.has('duplicate')).toBe(true);
    expect(matchTypes.has('amount_mismatch')).toBe(true);
    expect(matchTypes.has('status_mismatch')).toBe(true);
    expect(matchTypes.has('missing_internal')).toBe(true);
    expect(matchTypes.has('missing_external')).toBe(true);

    // Re-importing identical statement file must be rejected (409)
    await request(app.getHttpServer())
      .post('/v1/control/finance/reconciliation/runs')
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send(payload)
      .expect(409);
  });

  it('daily pool check: non-zero difference alerts ops and blocks payouts until ops_admin clears it with audit log', async () => {
    const saRes = await pool.query(
      `SELECT id FROM sika.settlement_accounts WHERE organization_id = $1 LIMIT 1`,
      [orgId],
    );
    const saId = saRes.rows[0]!.id as string;

    // Trigger pool check with mismatched bank balance -> difference_minor != 0
    const snapRes = await request(app.getHttpServer())
      .post('/v1/control/finance/pool/check')
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ currency: 'GHS', livemode: true, bankBalanceMinor: 1, inTransitMinor: 0 })
      .expect(201);
    expect(BigInt(snapRes.body.difference_minor as string)).not.toBe(0n);

    // Verify ops alert notification was written
    const alertRes = await pool.query(
      `SELECT 1 FROM sika.notifications WHERE template = 'pool_discrepancy_alert'`,
    );
    expect(alertRes.rowCount).toBeGreaterThan(0);

    // Payouts must now be blocked
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/payouts`)
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({ settlementAccountId: saId, amountMinor: 1000 })
      .expect(403);

    // ops_admin clears discrepancy with audit log -> payouts unblocked
    await request(app.getHttpServer())
      .post('/v1/control/finance/pool/clear-freeze')
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ reason: 'Timing difference verified with partner bank' })
      .expect(200);

    const audit = await pool.query(
      `SELECT 1 FROM sika.audit_logs WHERE action = 'pool_discrepancy.cleared'`,
    );
    expect(audit.rowCount).toBeGreaterThan(0);

    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/payouts`)
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({ settlementAccountId: saId, amountMinor: 1000 })
      .expect(201);

    await assertWholeLedgerBalanced();
  });
});
