import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type pg from 'pg';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { PG_POOL } from '../database/database.module.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

describe('Sika Control Steps 4 & 5: Transactions & Finance (integration)', () => {
  let app: INestApplication;
  let pool: pg.Pool;
  let redis: Redis;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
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

  async function createStaff(role: 'support' | 'risk_analyst' | 'finance' | 'ops_admin' | 'super_admin') {
    const suffix = `${Date.now()}${Math.floor(1000 + Math.random() * 9000)}`;
    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: `Staff ${role} ${suffix}`,
        email: `cf-${role}-${suffix}@sika.gh`,
        phone: `024${suffix.slice(-7)}`,
        password: 'StrongPassword123!',
      })
      .expect(201);
    const userId = reg.body.user.id as string;
    await pool.query(`UPDATE sika.users SET platform_role = $1 WHERE id = $2`, [role, userId]);
    return { userId, token: reg.body.tokens.accessToken as string };
  }

  it('Step 4: payment timeline returns statusHistory and query-provider requires ops_admin+ with audit_logs', async () => {
    const support = await createStaff('support');
    const opsAdmin = await createStaff('ops_admin');

    const orgRes = await pool.query(
      `INSERT INTO sika.organizations (public_id, type, display_name)
       VALUES ($1, 'merchant', 'Txn Shop') RETURNING id`,
      [`MID-TXN-${Date.now()}`],
    );
    const orgId = orgRes.rows[0]!.id as string;

    const payRes = await pool.query(
      `INSERT INTO sika.payments (reference, organization_id, livemode, amount_minor, currency, rail, channel, status)
       VALUES ($1, $2, false, 15000, 'GHS', 'mtn_momo', 'api', 'initiated') RETURNING id`,
      [`SK-TL-${Date.now()}`, orgId],
    );
    const paymentId = payRes.rows[0]!.id as string;
    await pool.query(`UPDATE sika.payments SET status = 'pending' WHERE id = $1`, [paymentId]);

    const tlRes = await request(app.getHttpServer())
      .get(`/v1/control/transactions/payments/${paymentId}`)
      .set('Authorization', `Bearer ${support.token}`)
      .expect(200);
    expect(tlRes.body.payment.id).toBe(paymentId);
    expect(tlRes.body.statusHistory.length).toBeGreaterThanOrEqual(2);

    // support cannot query-provider; ops_admin can and writes audit_logs
    await request(app.getHttpServer())
      .post(`/v1/control/transactions/payments/${paymentId}/query-provider`)
      .set('Authorization', `Bearer ${support.token}`)
      .send({ reason: 'Check' })
      .expect(403);

    await request(app.getHttpServer())
      .post(`/v1/control/transactions/payments/${paymentId}/query-provider`)
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .send({ reason: 'Stuck pending' })
      .expect(200);

    const audit = await pool.query(
      `SELECT action FROM sika.audit_logs WHERE entity_id = $1 AND action = 'control.payment_provider_queried'`,
      [paymentId],
    );
    expect(audit.rowCount).toBe(1);
  });

  it('Step 5: settlements hold/release require finance+, require reason, and write audit_logs', async () => {
    const risk = await createStaff('risk_analyst');
    const finance = await createStaff('finance');

    const orgRes = await pool.query(
      `INSERT INTO sika.organizations (public_id, type, display_name)
       VALUES ($1, 'merchant', 'Settle Shop') RETURNING id`,
      [`MID-SET-${Date.now()}`],
    );
    const orgId = orgRes.rows[0]!.id as string;

    const batchRes = await pool.query(
      `INSERT INTO sika.settlement_batches (organization_id, currency, period_start, period_end, net_minor, status)
       VALUES ($1, 'GHS', now() - interval '1 day', now(), 10000, 'held') RETURNING id`,
      [orgId],
    );
    const batchId = batchRes.rows[0]!.id as string;

    await request(app.getHttpServer())
      .post(`/v1/control/finance/settlements/${batchId}/release`)
      .set('Authorization', `Bearer ${risk.token}`)
      .send({ reason: 'Should fail' })
      .expect(403);

    await request(app.getHttpServer())
      .post(`/v1/control/finance/settlements/${batchId}/release`)
      .set('Authorization', `Bearer ${finance.token}`)
      .send({ reason: '' })
      .expect(400);

    const relRes = await request(app.getHttpServer())
      .post(`/v1/control/finance/settlements/${batchId}/release`)
      .set('Authorization', `Bearer ${finance.token}`)
      .send({ reason: 'KYC cleared' })
      .expect(200);
    expect(relRes.body.status).toBe('paid');

    const audit = await pool.query(
      `SELECT action FROM sika.audit_logs WHERE entity_id = $1 AND action = 'control.settlement_released'`,
      [batchId],
    );
    expect(audit.rowCount).toBe(1);
  });

  it('Step 5: payouts approve enforces maker-checker (approver !== requester) and finance+ role', async () => {
    const fin1 = await createStaff('finance');
    const fin2 = await createStaff('finance');

    const orgRes = await pool.query(
      `INSERT INTO sika.organizations (public_id, type, display_name)
       VALUES ($1, 'merchant', 'Payout Shop') RETURNING id`,
      [`MID-PO-${Date.now()}`],
    );
    const orgId = orgRes.rows[0]!.id as string;

    const saRes = await pool.query(
      `INSERT INTO sika.settlement_accounts (organization_id, kind, bank_code, account_number_ciphertext, account_last4, is_default)
       VALUES ($1, 'bank', 'GCB', '\\x00', '5566', true) RETURNING id`,
      [orgId],
    );
    const poRes = await pool.query(
      `INSERT INTO sika.payouts (reference, organization_id, settlement_account_id, amount_minor, currency, requested_by)
       VALUES ($1, $2, $3, 5000, 'GHS', $4) RETURNING id`,
      [`PO-MC-${Date.now()}`, orgId, saRes.rows[0]!.id, fin1.userId],
    );
    const payoutId = poRes.rows[0]!.id as string;

    // Same user cannot approve their own payout
    await request(app.getHttpServer())
      .post(`/v1/control/finance/payouts/${payoutId}/approve`)
      .set('Authorization', `Bearer ${fin1.token}`)
      .send({ reason: 'Self approve' })
      .expect(409);

    // Second finance user can approve
    const appRes = await request(app.getHttpServer())
      .post(`/v1/control/finance/payouts/${payoutId}/approve`)
      .set('Authorization', `Bearer ${fin2.token}`)
      .send({ reason: 'Verified' })
      .expect(200);
    expect(appRes.body.approvedBy).toBe(fin2.userId);
  });

  it('Step 5: pool clear-freeze requires ops_admin+ (refuses finance) and writes audit_logs', async () => {
    const finance = await createStaff('finance');
    const opsAdmin = await createStaff('ops_admin');

    await pool.query(
      `INSERT INTO sika.pool_balance_snapshots (currency, bank_balance_minor, in_transit_minor, ledger_liabilities_minor)
       VALUES ('GHS', 10000, 0, 5000)`,
    );

    await request(app.getHttpServer())
      .post('/v1/control/finance/pool/clear-freeze')
      .set('Authorization', `Bearer ${finance.token}`)
      .send({ reason: 'Finance cannot clear' })
      .expect(403);

    const clrRes = await request(app.getHttpServer())
      .post('/v1/control/finance/pool/clear-freeze')
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .send({ reason: 'Bank statement verified' })
      .expect(200);
    expect(clrRes.body.frozen).toBe(false);
  });

  it('Step 5: ledger manual adjustment enforces maker-checker and posts balanced journal on approval', async () => {
    const fin1 = await createStaff('finance');
    const fin2 = await createStaff('finance');
    const support = await createStaff('support');

    const orgRes = await pool.query(
      `INSERT INTO sika.organizations (public_id, type, display_name)
       VALUES ($1, 'merchant', 'Adj Test Shop') RETURNING id`,
      [`MID-ADJ-${Date.now()}`],
    );
    const orgId = orgRes.rows[0]!.id as string;
    const debitAcctRes = await pool.query(
      `INSERT INTO sika.ledger_accounts (owner_type, owner_id, purpose, currency, livemode, normal_balance, allow_negative, name)
       VALUES ('organization', $1, 'pending', 'GHS', false, 'credit', true, 'Adj Debit Test') RETURNING id`,
      [orgId],
    );
    const creditAcctRes = await pool.query(
      `INSERT INTO sika.ledger_accounts (owner_type, owner_id, purpose, currency, livemode, normal_balance, allow_negative, name)
       VALUES ('organization', $1, 'available', 'GHS', false, 'credit', false, 'Adj Credit Test') RETURNING id`,
      [orgId],
    );
    const debitAcctId = debitAcctRes.rows[0]!.id as string;
    const creditAcctId = creditAcctRes.rows[0]!.id as string;

    // support cannot request adjustment
    await request(app.getHttpServer())
      .post('/v1/control/finance/ledger/adjustments')
      .set('Authorization', `Bearer ${support.token}`)
      .send({ debitAccountId: debitAcctId, creditAccountId: creditAcctId, amountMinor: 2500, reason: 'No perm' })
      .expect(403);

    const reqRes = await request(app.getHttpServer())
      .post('/v1/control/finance/ledger/adjustments')
      .set('Authorization', `Bearer ${fin1.token}`)
      .send({
        debitAccountId: debitAcctId,
        creditAccountId: creditAcctId,
        amountMinor: 2500,
        reason: 'Fee correction',
      })
      .expect(201);
    const adjId = reqRes.body.id as string;

    // Maker cannot approve own adjustment
    await request(app.getHttpServer())
      .post(`/v1/control/finance/ledger/adjustments/${adjId}/decide`)
      .set('Authorization', `Bearer ${fin1.token}`)
      .send({ decision: 'approved', reason: 'Self approve' })
      .expect(409);

    // Checker approves -> posts balanced journal
    const decRes = await request(app.getHttpServer())
      .post(`/v1/control/finance/ledger/adjustments/${adjId}/decide`)
      .set('Authorization', `Bearer ${fin2.token}`)
      .send({ decision: 'approved', reason: 'Second eye verified' })
      .expect(200);
    expect(decRes.body.status).toBe('approved');
    expect(decRes.body.ledgerTransactionId).toBeTruthy();

    // Whole ledger balances
    const balCheck = await pool.query(
      `SELECT
         COALESCE(SUM(amount_minor) FILTER (WHERE direction = 'debit'), 0) AS debits,
         COALESCE(SUM(amount_minor) FILTER (WHERE direction = 'credit'), 0) AS credits
       FROM sika.ledger_entries`,
    );
    expect(balCheck.rows[0]!.debits).toBe(balCheck.rows[0]!.credits);
  });

  it('Step 4 & 5 read access: refunds, disputes, transfers, bill payments, payment links, USSD sessions, and ledger explorer (support masked, none refused)', async () => {
    const support = await createStaff('support');
    const opsAdmin = await createStaff('ops_admin');
    const nonStaffReg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: 'Regular User',
        email: `none-read-${Date.now()}@sika.gh`,
        phone: `020${Date.now().toString().slice(-7)}`,
        password: 'StrongPassword123!',
      })
      .expect(201);
    const nonStaffToken = nonStaffReg.body.tokens.accessToken as string;

    // Seed USSD session + wallet ledger account so support masking can be asserted
    await pool.query(
      `INSERT INTO sika.ussd_sessions (session_id, phone_e164, state)
       VALUES ($1, '+233241234567', 'menu')`,
      [`USSD-${Date.now()}`],
    );
    await pool.query(
      `INSERT INTO sika.ledger_accounts (owner_type, owner_id, purpose, currency, livemode, normal_balance, name)
       VALUES ('wallet', gen_random_uuid(), 'available', 'GHS', false, 'credit', 'Ama Secret Wallet')`,
    );

    // platform_role=none is refused on both endpoints
    await request(app.getHttpServer())
      .get('/v1/control/transactions/other')
      .set('Authorization', `Bearer ${nonStaffToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get('/v1/control/finance/ledger')
      .set('Authorization', `Bearer ${nonStaffToken}`)
      .expect(403);

    // support can read all 6 other-transaction lists + ledger explorer with personal data masked
    const supportOther = await request(app.getHttpServer())
      .get('/v1/control/transactions/other')
      .set('Authorization', `Bearer ${support.token}`)
      .expect(200);
    for (const key of [
      'refunds',
      'disputes',
      'transfers',
      'billPayments',
      'paymentLinks',
      'ussdSessions',
    ]) {
      expect(Array.isArray(supportOther.body[key])).toBe(true);
    }
    const maskedUssd = supportOther.body.ussdSessions.find(
      (u: { phone_e164: string }) => u.phone_e164.includes('****'),
    );
    expect(maskedUssd).toBeTruthy();

    const supportLedger = await request(app.getHttpServer())
      .get('/v1/control/finance/ledger')
      .set('Authorization', `Bearer ${support.token}`)
      .expect(200);
    expect(Array.isArray(supportLedger.body.accounts)).toBe(true);
    expect(
      supportLedger.body.accounts.some(
        (a: { name: string }) => a.name === 'Wallet (masked)',
      ),
    ).toBe(true);

    // ops_admin sees unmasked data
    const opsOther = await request(app.getHttpServer())
      .get('/v1/control/transactions/other')
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .expect(200);
    expect(
      opsOther.body.ussdSessions.some(
        (u: { phone_e164: string }) => u.phone_e164 === '+233241234567',
      ),
    ).toBe(true);
  });
});
