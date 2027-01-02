import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { PG_POOL } from '../database/database.module.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import type { Redis } from 'ioredis';

describe('Step 11 Add-ons: Customer 360, Merchant Help, Regulatory, Status & Health Score', () => {
  let app: INestApplication;
  let pool: pg.Pool;
  let redis: Redis;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    await app.init();
    pool = moduleRef.get(PG_POOL);
    redis = moduleRef.get(REDIS_CLIENT);
  });

  beforeEach(async () => {
    await redis.flushdb();
  });

  afterAll(async () => {
    await app.close();
  });

  async function createStaffToken(role: 'support' | 'risk_analyst' | 'finance' | 'ops_admin' | 'super_admin') {
    const tag = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const email = `st11-${role}-${tag}@sika.gh`;
    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: `Staff ${role}`, email, password: 'Password123!' })
      .expect(201);
    const userId = reg.body.user.id as string;
    await pool.query(`UPDATE sika.users SET platform_role = $1 WHERE id = $2`, [role, userId]);
    return { userId, token: reg.body.tokens.accessToken as string };
  }

  async function createMerchantWithPayment(payerPhone: string) {
    const tag = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: `Merch ${tag}`, email: `m11-${tag}@sika.gh`, password: 'Password123!' })
      .expect(201);
    const token = reg.body.tokens.accessToken as string;

    const orgRes = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${token}`)
      .send({ type: 'merchant', displayName: `Shop11 ${tag}` })
      .expect(201);
    const orgId = orgRes.body.id as string;

    const keyRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${token}`)
      .send({ livemode: false })
      .expect(201);
    const skTest = keyRes.body.secretKey as string;

    const payRes = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', `st11-pay-${tag}`)
      .send({ amountMinor: 15000, rail: 'mtn_momo', payerPhone })
      .expect(201);

    return { token, orgId, paymentId: payRes.body.id as string, paymentRef: payRes.body.reference as string };
  }

  it('A: Customer 360 global phone search, masked PII for support, and role-gated quick actions', async () => {
    const custPhone = `024${String(Math.floor(1000000 + Math.random() * 8999999))}`;
    const { paymentId } = await createMerchantWithPayment(custPhone);
    const { token: supportToken } = await createStaffToken('support');
    const { token: riskToken } = await createStaffToken('risk_analyst');

    // Global search finds customer by phone
    const searchRes = await request(app.getHttpServer())
      .get(`/v1/control/search?q=${encodeURIComponent(custPhone)}`)
      .set('Authorization', `Bearer ${supportToken}`)
      .expect(200);
    expect(searchRes.body.customers.length).toBeGreaterThan(0);

    // Support sees masked phone and cannot add risk note or watchlist
    const c360Sup = await request(app.getHttpServer())
      .get(`/v1/control/customers/360?phone=${encodeURIComponent(custPhone)}`)
      .set('Authorization', `Bearer ${supportToken}`)
      .expect(200);
    expect(c360Sup.body.customer.phoneE164).toContain('****');
    expect(c360Sup.body.payments.length).toBeGreaterThan(0);
    expect(c360Sup.body.allowedActions.logCall).toBe(true);
    expect(c360Sup.body.allowedActions.addRiskNote).toBe(false);
    expect(c360Sup.body.allowedActions.addToWatchlist).toBe(false);

    await request(app.getHttpServer())
      .post('/v1/control/customers/360/risk-note')
      .set('Authorization', `Bearer ${supportToken}`)
      .send({ phone: custPhone, note: 'Should be blocked' })
      .expect(403);

    // Support logs call + opens ticket + resends receipt
    await request(app.getHttpServer())
      .post('/v1/control/customers/360/call-log')
      .set('Authorization', `Bearer ${supportToken}`)
      .send({ phone: custPhone, outcome: 'resolved', summary: 'Confirmed MoMo prompt sent', paymentId })
      .expect(201);

    await request(app.getHttpServer())
      .post('/v1/control/customers/360/resend-receipt')
      .set('Authorization', `Bearer ${supportToken}`)
      .send({ paymentId })
      .expect(200);

    // Risk analyst adds risk note + watchlist
    await request(app.getHttpServer())
      .post('/v1/control/customers/360/risk-note')
      .set('Authorization', `Bearer ${riskToken}`)
      .send({ phone: custPhone, note: 'Repeated chargeback claim' })
      .expect(201);

    await request(app.getHttpServer())
      .post('/v1/control/customers/360/watchlist')
      .set('Authorization', `Bearer ${riskToken}`)
      .send({ phone: custPhone, reason: 'Confirmed fraud pattern' })
      .expect(201);

    const c360Risk = await request(app.getHttpServer())
      .get(`/v1/control/customers/360?phone=${encodeURIComponent(custPhone)}`)
      .set('Authorization', `Bearer ${riskToken}`)
      .expect(200);
    expect(c360Risk.body.customer.blocklisted).toBe(true);
    expect(c360Risk.body.calls.length).toBe(1);
    expect(c360Risk.body.riskNotes.length).toBe(1);
  });

  it('B: Merchant Self-Service Centre explains failure, handles tickets/ratings, disputes, payout tracker & integration health', async () => {
    const { token, orgId, paymentRef } = await createMerchantWithPayment('0241111111'); // sandbox decline

    const expRes = await request(app.getHttpServer())
      .get(`/v1/organizations/${orgId}/payments/${paymentRef}/explain-failure`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(expRes.body.title).toBeTruthy();
    expect(expRes.body.customerAction).toBeTruthy();

    const artRes = await request(app.getHttpServer())
      .get(`/v1/organizations/${orgId}/help/articles?q=MoMo`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(artRes.body.length).toBeGreaterThan(0);

    const tktRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/help/tickets`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        category: 'payment_failed',
        subject: 'Customer debited',
        description: 'Please check payment',
        paymentReference: paymentRef,
      })
      .expect(201);
    const ticketId = tktRes.body.id as string;

    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/help/tickets/${ticketId}/reply`)
      .set('Authorization', `Bearer ${token}`)
      .send({ body: 'Customer shared SMS ref' })
      .expect(201);

    const rateRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/help/tickets/${ticketId}/rate`)
      .set('Authorization', `Bearer ${token}`)
      .send({ rating: 5, comment: 'Fast help' })
      .expect(200);
    expect(rateRes.body.rating).toBe(5);

    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/payments/${paymentRef}/dispute`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: 'Goods delivered with signed waybill' })
      .expect(201);

    await request(app.getHttpServer())
      .get(`/v1/organizations/${orgId}/payout-tracker?livemode=false`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    const ihRes = await request(app.getHttpServer())
      .get(`/v1/organizations/${orgId}/integration-health?livemode=false`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(typeof ihRes.body.healthy).toBe('boolean');
  });

  it('C: Regulatory Reporting Pack enforces STR role restrictions and prepared->reviewed->approved->submitted workflow', async () => {
    const { token: finToken } = await createStaffToken('finance');
    const { token: superToken } = await createStaffToken('super_admin');

    const tplsRes = await request(app.getHttpServer())
      .get('/v1/control/regulatory/templates')
      .set('Authorization', `Bearer ${superToken}`)
      .expect(200);
    const bogTpl = (tplsRes.body as Array<{ id: string; code: string }>).find((t) => t.code === 'bog_monthly_psp_return')!;
    const ficTpl = (tplsRes.body as Array<{ id: string; code: string }>).find((t) => t.code === 'fic_monthly_str_register')!;

    // Finance cannot generate FIC STR register (403)
    await request(app.getHttpServer())
      .post('/v1/control/regulatory/reports/generate')
      .set('Authorization', `Bearer ${finToken}`)
      .send({ templateId: ficTpl.id, periodMonth: '2026-12' })
      .expect(403);

    // Finance can generate BoG return and mark reviewed, but cannot Compliance Approve (403)
    const genRes = await request(app.getHttpServer())
      .post('/v1/control/regulatory/reports/generate')
      .set('Authorization', `Bearer ${finToken}`)
      .send({ templateId: bogTpl.id, periodMonth: '2026-12' })
      .expect(201);
    const reportId = genRes.body.id as string;
    expect(genRes.body.status).toBe('prepared');

    await request(app.getHttpServer())
      .post(`/v1/control/regulatory/reports/${reportId}/transition`)
      .set('Authorization', `Bearer ${finToken}`)
      .send({ action: 'review' })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/v1/control/regulatory/reports/${reportId}/transition`)
      .set('Authorization', `Bearer ${finToken}`)
      .send({ action: 'approve' })
      .expect(403);

    // Super admin (Compliance Officer) approves and submits
    await request(app.getHttpServer())
      .post(`/v1/control/regulatory/reports/${reportId}/transition`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ action: 'approve' })
      .expect(200);

    const subRes = await request(app.getHttpServer())
      .post(`/v1/control/regulatory/reports/${reportId}/transition`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ action: 'submit', submissionReference: 'BOG-2026-12-001' })
      .expect(200);
    expect(subRes.body.status).toBe('submitted');
    expect(subRes.body.submission_reference).toBe('BOG-2026-12-001');
  });

  it('D: Public Status Page exposes zero PII/internal data and Control manages incidents with role checks', async () => {
    const secretPhone = '0249988776';
    await createMerchantWithPayment(secretPhone);
    const { token: supportToken } = await createStaffToken('support');
    const { token: opsToken } = await createStaffToken('ops_admin');

    // Support cannot publish incidents (403)
    await request(app.getHttpServer())
      .post('/v1/control/status/incidents')
      .set('Authorization', `Bearer ${supportToken}`)
      .send({ title: 'Unauthorized', componentCode: 'mtn_momo', message: 'Blocked' })
      .expect(403);

    // Ops admin publishes maintenance/incident
    const incRes = await request(app.getHttpServer())
      .post('/v1/control/status/incidents')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({
        title: 'MTN MoMo scheduled maintenance',
        componentCode: 'mtn_momo',
        kind: 'maintenance',
        severity: 'minor',
        message: 'Brief 5-minute maintenance window.',
      })
      .expect(201);
    expect(incRes.body.id).toBeTruthy();

    // Public status endpoint returns components & zero PII
    const pubRes = await request(app.getHttpServer()).get('/v1/status').expect(200);
    expect(pubRes.body.components.length).toBe(5);
    const serialized = JSON.stringify(pubRes.body);
    expect(serialized).not.toContain('249988776');
    expect(serialized).not.toContain('Shop11');
    expect(serialized).not.toContain('@sika.gh');

    await request(app.getHttpServer())
      .post('/v1/status/subscribe')
      .send({ email: `status-${Date.now()}@sika.gh` })
      .expect(200);
  });

  it('E: Merchant Health Score calculates 0-100, opens review case on red, and NEVER auto-suspends or holds funds', async () => {
    const { orgId } = await createMerchantWithPayment('0241111111');
    const { token: riskToken } = await createStaffToken('risk_analyst');

    // Make org live and seed high decline + dispute rate so score drops to red
    await pool.query(`UPDATE sika.organizations SET status = 'live' WHERE id = $1`, [orgId]);
    for (let i = 0; i < 6; i += 1) {
      await pool.query(
        `INSERT INTO sika.payments (reference, organization_id, livemode, amount_minor, fee_minor, currency, rail, channel, status, risk_score)
         VALUES ($1, $2, true, 10000, 195, 'GHS', 'mtn_momo', 'api', 'failed', 80)`,
        [`SK-RED-${Date.now()}-${i}`, orgId],
      );
    }
    const payRow = await pool.query(`SELECT id FROM sika.payments WHERE organization_id = $1 LIMIT 1`, [orgId]);
    await pool.query(
      `INSERT INTO sika.disputes (payment_id, amount_minor, reason_code, status)
       VALUES ($1, 10000, 'chargeback_test', 'open')`,
      [payRow.rows[0]!.id],
    );

    const calcRes = await request(app.getHttpServer())
      .post('/v1/control/health-scores/recalculate')
      .set('Authorization', `Bearer ${riskToken}`)
      .send({ organizationId: orgId })
      .expect(200);
    expect(calcRes.body.results[0].band).toBe('red');
    expect(calcRes.body.results[0].topReasons.length).toBeGreaterThan(0);

    // Organization MUST remain 'live' (never auto-suspended) and have zero auto fund_holds
    const orgCheck = await pool.query(`SELECT status FROM sika.organizations WHERE id = $1`, [orgId]);
    expect(orgCheck.rows[0]!.status).toBe('live');
    const holdsCheck = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM sika.fund_holds fh
       JOIN sika.ledger_accounts la ON la.id = fh.account_id
       WHERE la.owner_type = 'organization' AND la.owner_id = $1`,
      [orgId],
    );
    expect(holdsCheck.rows[0]!.cnt).toBe(0);

    // Review case was opened for human approval
    const rcCheck = await pool.query(
      `SELECT rc.id FROM sika.review_cases rc
       JOIN sika.risk_assessments ra ON ra.id = rc.assessment_id
       WHERE ra.organization_id = $1`,
      [orgId],
    );
    expect(rcCheck.rowCount).toBeGreaterThan(0);
  });
});
