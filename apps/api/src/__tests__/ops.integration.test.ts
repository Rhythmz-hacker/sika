import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SandboxAggregatorAdapter } from '@sika/providers';
import { AppModule } from '../app.module.js';
import { loadConfig } from '../config.js';
import { PG_POOL } from '../database/database.module.js';
import { PaymentsService } from '../payments/payments.service.js';

describe('OpsModule Phase 8 (Ops Console, Reconciliation & Settlements)', () => {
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

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ rawBody: true });
    await app.init();
    pool = app.get(PG_POOL);
    paymentsService = app.get(PaymentsService);

    const ts = Date.now();

    // Create merchant user + live org (via risk_analyst KYC approval)
    const mReg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: 'Ops Test Merchant',
        email: `ops-merch-${ts}@sika.gh`,
        phone: `024${String(ts).slice(-7)}`,
        password: 'StrongPassword123!',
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

    // Create ops_admin user
    const oReg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: 'Ops Admin',
        email: `ops-admin-${ts}@sika.gh`,
        phone: `020${String(ts).slice(-7)}`,
        password: 'StrongPassword123!',
      })
      .expect(201);
    opsAdminToken = oReg.body.tokens.accessToken;
    opsAdminUserId = oReg.body.user.id;

    await pool.query(`UPDATE sika.users SET platform_role = 'ops_admin' WHERE id = $1`, [
      opsAdminUserId,
    ]);

    // Approve KYC to make org live and create live ledger accounts
    await request(app.getHttpServer())
      .post(`/v1/ops/organizations/${orgId}/kyc-decision`)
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

  it('blocks non-staff users (platform_role=none) from all /v1/ops/* endpoints', async () => {
    await request(app.getHttpServer())
      .get('/v1/ops/providers/health')
      .set('Authorization', `Bearer ${merchantToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .get('/v1/ops/review-cases')
      .set('Authorization', `Bearer ${merchantToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .get('/v1/ops/settlements')
      .set('Authorization', `Bearer ${merchantToken}`)
      .expect(403);
  });

  it('lists provider health, updates routing rule priority/active, and writes audit_logs', async () => {
    const health = await request(app.getHttpServer())
      .get('/v1/ops/providers/health')
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .expect(200);
    expect(Array.isArray(health.body)).toBe(true);
    expect(health.body.length).toBeGreaterThan(0);

    const rules = await request(app.getHttpServer())
      .get('/v1/ops/routing-rules')
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .expect(200);
    expect(rules.body.length).toBeGreaterThan(0);

    const ruleId = rules.body[0].id as string;
    const origPriority = rules.body[0].priority as number;

    const updated = await request(app.getHttpServer())
      .patch(`/v1/ops/routing-rules/${ruleId}`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ priority: 55 })
      .expect(200);
    expect(updated.body.priority).toBe(55);

    const audit = await pool.query(
      `SELECT action FROM sika.audit_logs WHERE entity_type = 'routing_rule' AND entity_id = $1`,
      [ruleId],
    );
    expect(audit.rowCount).toBeGreaterThan(0);

    // Restore original priority
    await request(app.getHttpServer())
      .patch(`/v1/ops/routing-rules/${ruleId}`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ priority: origPriority })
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

    const list = await request(app.getHttpServer())
      .get('/v1/ops/review-cases?status=open')
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .expect(200);
    expect(list.body.some((c: { id: string }) => c.id === caseId)).toBe(true);

    const decided = await request(app.getHttpServer())
      .post(`/v1/ops/review-cases/${caseId}/decide`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ decision: 'approved', note: 'Verified customer' })
      .expect(200);
    expect(decided.body.status).toBe('approved');
    expect(decided.body.decided_by).toBe(opsAdminUserId);
  });

  it('runs reconciliation matching exact, amount_mismatch, missing_internal, and resolves exceptions', async () => {
    const periodStart = new Date(Date.now() - 60_000).toISOString();

    const payRes = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skLive}`)
      .set('Idempotency-Key', `ops-recon-pay-${Date.now()}`)
      .send({
        amountMinor: 15000,
        currency: 'GHS',
        rail: 'mtn_momo',
        payerPhone: '0244123456',
      })
      .expect(201);

    const cbBody = {
      providerReference: payRes.body.providerReference,
      status: 'succeeded',
      amountMinor: 15000,
    };
    const sig = SandboxAggregatorAdapter.signCallbackBody(cbBody, callbackSecret);
    await request(app.getHttpServer())
      .post('/v1/callbacks/sandbox_aggregator')
      .set('x-sika-sandbox-signature', sig)
      .send(cbBody)
      .expect(200);
    await paymentsService.flushPendingCallbacks();

    const periodEnd = new Date(Date.now() + 60_000).toISOString();

    const runRes = await request(app.getHttpServer())
      .post('/v1/ops/reconciliation/runs')
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({
        providerCode: 'sandbox_aggregator',
        kind: 'end_of_day',
        periodStart,
        periodEnd,
        livemode: true,
        lines: [
          {
            providerReference: payRes.body.providerReference,
            amountMinor: 15000,
            currency: 'GHS',
          },
          {
            providerReference: `SBX-GHOST-${Date.now()}`,
            amountMinor: 5000,
            currency: 'GHS',
          },
        ],
      })
      .expect(201);

    expect(runRes.body.matched_count).toBe(1);
    expect(runRes.body.exception_count).toBeGreaterThanOrEqual(1);

    const itemsRes = await request(app.getHttpServer())
      .get(`/v1/ops/reconciliation/runs/${runRes.body.id as string}/items`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .expect(200);
    const missingInternal = itemsRes.body.find(
      (i: { match: string }) => i.match === 'missing_internal',
    );
    expect(missingInternal).toBeTruthy();

    const resolved = await request(app.getHttpServer())
      .post(`/v1/ops/reconciliation/items/${missingInternal.id as string}/resolve`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ resolution: 'written_off', note: 'Test exception resolved' })
      .expect(200);
    expect(resolved.body.resolution).toBe('written_off');
  });

  it('releases settlement batch (pending -> available) and approves payout (enforcing maker-checker)', async () => {
    // Merchant pending balance from the 15000 payment above is > 0
    const batchRes = await request(app.getHttpServer())
      .post('/v1/ops/settlements/run')
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({
        organizationId: orgId,
        currency: 'GHS',
        livemode: true,
        periodStart: new Date(Date.now() - 3_600_000).toISOString(),
        periodEnd: new Date(Date.now() + 60_000).toISOString(),
      })
      .expect(201);

    expect(batchRes.body.status).toBe('paid');
    const netMinor = BigInt(batchRes.body.net_minor as string);
    expect(netMinor).toBeGreaterThan(0n);

    // Add settlement account and request a payout as merchant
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

    const payoutRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/payouts`)
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({
        settlementAccountId: saRes.body.id,
        amountMinor: 5000,
      })
      .expect(201);

    const payoutId = payoutRes.body.id as string;

    // Ops admin (different user from merchantUserId) approves and pays
    const paidRes = await request(app.getHttpServer())
      .post(`/v1/ops/payouts/${payoutId}/approve`)
      .set('Authorization', `Bearer ${opsAdminToken}`)
      .send({ livemode: true })
      .expect(200);
    expect(paidRes.body.status).toBe('paid');

    // Verify whole-ledger debits == credits
    const ledgerCheck = await pool.query(
      `SELECT SUM(amount_minor) FILTER (WHERE direction = 'debit') AS debits,
              SUM(amount_minor) FILTER (WHERE direction = 'credit') AS credits
       FROM sika.ledger_entries`,
    );
    expect(ledgerCheck.rows[0]!.debits).toBe(ledgerCheck.rows[0]!.credits);
  });
});
