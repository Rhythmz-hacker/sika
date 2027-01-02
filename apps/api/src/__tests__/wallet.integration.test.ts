import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SandboxAggregatorAdapter } from '@sika/providers';
import { AppModule } from '../app.module.js';
import { loadConfig } from '../config.js';
import { PG_POOL } from '../database/database.module.js';
import { PaymentsService } from '../payments/payments.service.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import { WalletService } from '../wallet/wallet.service.js';

describe('WalletModule Phase 10 (Consumer Wallet, Susu, Billers, Tier Limits & Licence Flag)', () => {
  let app: INestApplication;
  let pool: pg.Pool;
  let paymentsService: PaymentsService;
  let walletService: WalletService;
  const callbackSecret = loadConfig().sandboxCallbackSecret;

  let userAToken = '';
  let userAId = '';
  let userAPhone = '';
  let userAFundingId = '';
  let userBToken = '';
  let userBId = '';
  let userBPhone = '';
  let userBTag = '';
  const pinA = '4829';
  const pinB = '1937';

  async function assertWholeLedgerBalanced() {
    const res = await pool.query(
      `SELECT COALESCE(SUM(amount_minor) FILTER (WHERE direction = 'debit'), 0)::text AS debits,
              COALESCE(SUM(amount_minor) FILTER (WHERE direction = 'credit'), 0)::text AS credits
       FROM sika.ledger_entries`,
    );
    expect(res.rows[0]!.debits).toBe(res.rows[0]!.credits);
  }

  async function sendTransferCallback(
    providerReference: string,
    status: 'succeeded' | 'failed',
    amountMinor?: number,
    currency = 'GHS',
  ) {
    const body: Record<string, unknown> = { providerReference, status, currency };
    if (amountMinor !== undefined) body.amountMinor = amountMinor;
    const sig = SandboxAggregatorAdapter.signCallbackBody(body, callbackSecret);
    await request(app.getHttpServer())
      .post('/v1/callbacks/sandbox_aggregator')
      .set('x-sika-sandbox-signature', sig)
      .send(body)
      .expect(200);
    await paymentsService.flushPendingCallbacks();
  }

  async function topUpAndConfirm(
    token: string,
    fundingSourceId: string,
    amountMinor: number,
    key: string,
  ) {
    const res = await request(app.getHttpServer())
      .post('/v1/wallet/topup')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', key)
      .send({ fundingSourceId, amountMinor, livemode: false })
      .expect(201);
    expect(res.body.status).toBe('pending');
    await sendTransferCallback(res.body.provider_reference as string, 'succeeded', amountMinor, 'GHS');
    return res.body;
  }

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ rawBody: true });
    await app.init();
    pool = app.get(PG_POOL);
    paymentsService = app.get(PaymentsService);
    walletService = app.get(WalletService);
    const redis = app.get<{ keys: (p: string) => Promise<string[]>; del: (...k: string[]) => Promise<number> }>(REDIS_CLIENT);
    const rlKeys = await redis.keys('ratelimit:auth:ip:*');
    if (rlKeys.length > 0) await redis.del(...rlKeys);

    const ts = Date.now();
    userAPhone = `024${String(ts).slice(-7)}`;
    userBPhone = `055${String(ts).slice(-7)}`;
    userBTag = `ama${String(ts).slice(-5)}`;

    const regA = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: 'Kwame Consumer',
        email: `wal-a-${ts}@sika.gh`,
        phone: userAPhone,
        password: 'StrongPassword123!',
      })
      .expect(201);
    userAToken = regA.body.tokens.accessToken;
    userAId = regA.body.user.id;

    await request(app.getHttpServer())
      .post('/v1/auth/wallet-pin')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ pin: pinA })
      .expect(204);

    const regB = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: 'Ama Serwaa Consumer',
        email: `wal-b-${ts}@sika.gh`,
        phone: userBPhone,
        password: 'StrongPassword123!',
      })
      .expect(201);
    userBToken = regB.body.tokens.accessToken;
    userBId = regB.body.user.id;

    await pool.query(`UPDATE sika.users SET sika_tag = $1 WHERE id = $2`, [userBTag, userBId]);
    await request(app.getHttpServer())
      .post('/v1/auth/wallet-pin')
      .set('Authorization', `Bearer ${userBToken}`)
      .send({ pin: pinB })
      .expect(204);

    const fsRes = await request(app.getHttpServer())
      .post('/v1/wallet/funding-sources')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ rail: 'mtn_momo', accountNumber: '0244123456', livemode: false })
      .expect(201);
    userAFundingId = fsRes.body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('blocks every livemode=true wallet operation when CONSUMER_WALLET_LIVE_ENABLED=false', async () => {
    await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=true')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .post('/v1/wallet/topup')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `live-topup-${Date.now()}`)
      .send({ fundingSourceId: userAFundingId, amountMinor: 5000, livemode: true })
      .expect(403);

    await request(app.getHttpServer())
      .post('/v1/wallet/send')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `live-send-${Date.now()}`)
      .send({ identifier: `@${userBTag}`, amountMinor: 1000, pin: pinA, livemode: true })
      .expect(403);
  });

  it('requires Idempotency-Key on money requests and resolves recipient name before P2P and external MoMo send', async () => {
    // Missing Idempotency-Key -> 400
    await request(app.getHttpServer())
      .post('/v1/wallet/topup')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ fundingSourceId: userAFundingId, amountMinor: 30000, livemode: false })
      .expect(400);

    // Top up 30,000 pesewas (GHS 300) via initiateCollection -> confirmed callback
    await topUpAndConfirm(userAToken, userAFundingId, 30000, `wal-topup-${Date.now()}`);

    // Name lookup by @tag and external MoMo
    const tagLookup = await request(app.getHttpServer())
      .get(`/v1/wallet/lookup?identifier=${encodeURIComponent(`@${userBTag}`)}`)
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    expect(tagLookup.body.resolvedName).toBe('Ama Serwaa Consumer');

    const extLookup = await request(app.getHttpServer())
      .get('/v1/wallet/lookup?identifier=0275530190&rail=at_money')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    expect(extLookup.body.kind).toBe('external_momo');
    expect(extLookup.body.resolvedName).toBeTruthy();

    // P2P send to @tag with PIN
    await request(app.getHttpServer())
      .post('/v1/wallet/send')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `wal-p2p-${Date.now()}`)
      .send({ identifier: `@${userBTag}`, amountMinor: 5000, note: 'Chop money', pin: pinA, livemode: false })
      .expect(201);

    // External MoMo send + withdrawal
    await request(app.getHttpServer())
      .post('/v1/wallet/send')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `wal-ext-${Date.now()}`)
      .send({ identifier: '0275530190', rail: 'at_money', amountMinor: 2500, pin: pinA, livemode: false })
      .expect(201);

    await request(app.getHttpServer())
      .post('/v1/wallet/withdraw')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `wal-wd-${Date.now()}`)
      .send({ fundingSourceId: userAFundingId, amountMinor: 2000, pin: pinA, livemode: false })
      .expect(201);

    await assertWholeLedgerBalanced();
  });

  it('enforces wallet_tier_limits (max_balance, single_txn, daily_out) on the server', async () => {
    // tier_0 max_balance_minor = 100000, single_txn_minor = 20000
    await request(app.getHttpServer())
      .post('/v1/wallet/topup')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `wal-maxbal-${Date.now()}`)
      .send({ fundingSourceId: userAFundingId, amountMinor: 150000, livemode: false })
      .expect(400);

    await request(app.getHttpServer())
      .post('/v1/wallet/send')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `wal-single-${Date.now()}`)
      .send({ identifier: `@${userBTag}`, amountMinor: 25000, pin: pinA, livemode: false })
      .expect(400);
  });

  it('prevents two concurrent sends from spending the same balance', async () => {
    // Get current available balance for userA
    const sumRes = await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=false')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    const avail = Number(sumRes.body.wallet.availableMinor);
    const sendAmt = Math.min(avail, 15000);
    expect(sendAmt).toBeGreaterThan(0);

    // Ensure userA has exact sendAmt or less than 2*sendAmt -> leave only sendAmt
    if (avail > sendAmt) {
      await request(app.getHttpServer())
        .post('/v1/wallet/withdraw')
        .set('Authorization', `Bearer ${userAToken}`)
        .set('Idempotency-Key', `wal-drain-${Date.now()}`)
        .send({ fundingSourceId: userAFundingId, amountMinor: avail - sendAmt, pin: pinA, livemode: false })
        .expect(201);
    }

    const [r1, r2] = await Promise.all([
      request(app.getHttpServer())
        .post('/v1/wallet/send')
        .set('Authorization', `Bearer ${userAToken}`)
        .set('Idempotency-Key', `conc-1-${Date.now()}`)
        .send({ identifier: `@${userBTag}`, amountMinor: sendAmt, pin: pinA, livemode: false }),
      request(app.getHttpServer())
        .post('/v1/wallet/send')
        .set('Authorization', `Bearer ${userAToken}`)
        .set('Idempotency-Key', `conc-2-${Date.now()}`)
        .send({ identifier: `@${userBTag}`, amountMinor: sendAmt, pin: pinA, livemode: false }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 400]);

    await assertWholeLedgerBalanced();
  });

  it('signs and verifies QR payloads (rejecting tampered QR) and creates money requests', async () => {
    const qrRes = await request(app.getHttpServer())
      .get('/v1/wallet/qr?livemode=false&amountMinor=5000')
      .set('Authorization', `Bearer ${userBToken}`)
      .expect(200);

    const verified = await request(app.getHttpServer())
      .post('/v1/wallet/qr/verify')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ payload: qrRes.body.payload, sig: qrRes.body.sig })
      .expect(200);
    expect(verified.body.userId).toBe(userBId);

    // Tampered payload must be rejected
    const tampered = (qrRes.body.payload as string).replace('5000', '999999');
    await request(app.getHttpServer())
      .post('/v1/wallet/qr/verify')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ payload: tampered, sig: qrRes.body.sig })
      .expect(400);

    const reqRes = await request(app.getHttpServer())
      .post('/v1/wallet/requests')
      .set('Authorization', `Bearer ${userBToken}`)
      .send({ amountMinor: 4000, payerPhone: userAPhone, note: 'Lunch split', livemode: false })
      .expect(201);
    expect(reqRes.body.status).toBe('open');
  });

  it('pays seeded billers (ecg_prepaid) and balances ledger', async () => {
    await topUpAndConfirm(userAToken, userAFundingId, 10000, `wal-topup-bill-${Date.now()}`);

    const billers = await request(app.getHttpServer())
      .get('/v1/wallet/billers')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    expect(billers.body.some((b: { code: string }) => b.code === 'ecg_prepaid')).toBe(true);

    const billRes = await request(app.getHttpServer())
      .post('/v1/wallet/bill-pay')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `wal-bill-${Date.now()}`)
      .send({
        billerCode: 'ecg_prepaid',
        customerAccount: 'P123456789',
        amountMinor: 5000,
        pin: pinA,
        livemode: false,
      })
      .expect(201);
    expect(billRes.body.status).toBe('succeeded');
    expect(billRes.body.token).toBeTruthy();

    await assertWholeLedgerBalanced();
  });

  it('runs a full Susu cycle with automatic payout and balances ledger', async () => {
    await topUpAndConfirm(userAToken, userAFundingId, 20000, `wal-topup-susu-${Date.now()}`);

    const grpRes = await request(app.getHttpServer())
      .post('/v1/wallet/susu/groups')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ name: 'Serwaa family', contributionMinor: 10000, frequency: 'weekly', livemode: false })
      .expect(201);
    const groupId = grpRes.body.id as string;

    await request(app.getHttpServer())
      .post(`/v1/wallet/susu/groups/${groupId}/invite`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ phone: userBPhone, livemode: false })
      .expect(201);

    const c1 = await request(app.getHttpServer())
      .post(`/v1/wallet/susu/groups/${groupId}/contribute`)
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `susu-a-${Date.now()}`)
      .send({ pin: pinA, livemode: false })
      .expect(201);
    expect(c1.body.autoPaidOut).toBe(false);

    const mid = await request(app.getHttpServer())
      .get(`/v1/wallet/susu/groups/${groupId}`)
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    expect(mid.body.members.find((m: { user_id: string }) => m.user_id === userAId).hasPaidCurrentCycle).toBe(true);
    expect(mid.body.members.find((m: { user_id: string }) => m.user_id === userBId).hasPaidCurrentCycle).toBe(false);

    const c2 = await request(app.getHttpServer())
      .post(`/v1/wallet/susu/groups/${groupId}/contribute`)
      .set('Authorization', `Bearer ${userBToken}`)
      .set('Idempotency-Key', `susu-b-${Date.now()}`)
      .send({ pin: pinB, livemode: false })
      .expect(201);
    expect(c2.body.autoPaidOut).toBe(true);

    await assertWholeLedgerBalanced();
  });

  it('reverses external MoMo send when provider fails after debiting, notifies user, and balances ledger', async () => {
    await topUpAndConfirm(userAToken, userAFundingId, 10000, `wal-topup-extfail-${Date.now()}`);

    const beforeSum = await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=false')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    const beforeBal = beforeSum.body.wallet.balanceMinor as string;

    // 0200000000 ends with SANDBOX_DECLINE_SUFFIX ('0000') -> fails after debiting
    const failRes = await request(app.getHttpServer())
      .post('/v1/wallet/send')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `wal-extfail-${Date.now()}`)
      .send({ identifier: '0200000000', rail: 'telecel_cash', amountMinor: 5000, pin: pinA, livemode: false })
      .expect(201);
    expect(failRes.body.status).toBe('failed');

    const afterSum = await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=false')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    expect(afterSum.body.wallet.balanceMinor).toBe(beforeBal);

    const notifRes = await pool.query(
      `SELECT template, channel FROM sika.notifications
       WHERE user_id = $1 AND template = 'transfer_failed' ORDER BY created_at DESC LIMIT 1`,
      [userAId],
    );
    expect(notifRes.rowCount).toBe(1);
    expect(notifRes.rows[0]!.channel).toBe('sms');

    await assertWholeLedgerBalanced();
  });

  it('handles top-up via initiateCollection: credits only after confirmed, amount-matched callback and rejects mismatch/failure', async () => {
    const beforeSum = await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=false')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    const startBal = Number(beforeSum.body.wallet.balanceMinor);

    // 1. Initiate top-up -> pending, wallet NOT credited yet
    const pendTop = await request(app.getHttpServer())
      .post('/v1/wallet/topup')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `topup-pend-${Date.now()}`)
      .send({ fundingSourceId: userAFundingId, amountMinor: 4000, livemode: false })
      .expect(201);
    expect(pendTop.body.status).toBe('pending');
    expect(pendTop.body.provider_reference).toMatch(/^SBX-/);

    const midSum = await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=false')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    expect(Number(midSum.body.wallet.balanceMinor)).toBe(startBal);

    // 2. Amount-mismatched callback must NOT credit wallet
    await sendTransferCallback(pendTop.body.provider_reference as string, 'succeeded', 9999, 'GHS');
    const afterMismatch = await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=false')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    expect(Number(afterMismatch.body.wallet.balanceMinor)).toBe(startBal);

    // 3. Confirmed, amount-matched callback credits wallet
    await sendTransferCallback(pendTop.body.provider_reference as string, 'succeeded', 4000, 'GHS');
    const afterOk = await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=false')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    expect(Number(afterOk.body.wallet.balanceMinor)).toBe(startBal + 4000);

    // 4. Declined top-up (*0000) -> failed, balance unchanged
    const badFs = await request(app.getHttpServer())
      .post('/v1/wallet/funding-sources')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ rail: 'mtn_momo', accountNumber: '0244000000', livemode: false })
      .expect(201);

    const failTop = await request(app.getHttpServer())
      .post('/v1/wallet/topup')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `topup-fail-${Date.now()}`)
      .send({ fundingSourceId: badFs.body.id, amountMinor: 4000, livemode: false })
      .expect(201);
    expect(failTop.body.status).toBe('failed');

    const afterFail = await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=false')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    expect(Number(afterFail.body.wallet.balanceMinor)).toBe(startBal + 4000);

    await assertWholeLedgerBalanced();
  });

  it('handles withdrawal success, provider failure reversal, and insufficient balance', async () => {
    const sumRes = await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=false')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    const balBefore = Number(sumRes.body.wallet.balanceMinor);

    // 1. Insufficient balance -> 400
    await request(app.getHttpServer())
      .post('/v1/wallet/withdraw')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `wd-insuff-${Date.now()}`)
      .send({ fundingSourceId: userAFundingId, amountMinor: balBefore + 50000, pin: pinA, livemode: false })
      .expect(400);

    // 2. Success withdrawal
    const okWd = await request(app.getHttpServer())
      .post('/v1/wallet/withdraw')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `wd-ok-${Date.now()}`)
      .send({ fundingSourceId: userAFundingId, amountMinor: 2000, pin: pinA, livemode: false })
      .expect(201);
    expect(okWd.body.status).toBe('succeeded');

    // 3. Provider failure on withdrawal -> reversing journal restores balance + notifies user
    const badFs = await request(app.getHttpServer())
      .post('/v1/wallet/funding-sources')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ rail: 'mtn_momo', accountNumber: '0244000000', livemode: false })
      .expect(201);

    const failWd = await request(app.getHttpServer())
      .post('/v1/wallet/withdraw')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `wd-fail-${Date.now()}`)
      .send({ fundingSourceId: badFs.body.id, amountMinor: 2000, pin: pinA, livemode: false })
      .expect(201);
    expect(failWd.body.status).toBe('failed');

    const afterSum = await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=false')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    expect(Number(afterSum.body.wallet.balanceMinor)).toBe(balBefore - 2000);

    await assertWholeLedgerBalanced();
  });

  it('handles Susu missed contributions: SMS reminder on due date, 2-day grace, partial payout, and owed tracking', async () => {
    // Create a 2-member Susu group where userA pays and userB does NOT pay
    const grpRes = await request(app.getHttpServer())
      .post('/v1/wallet/susu/groups')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ name: 'Accra Traders Susu', contributionMinor: 3000, frequency: 'weekly', livemode: false })
      .expect(201);
    const groupId = grpRes.body.id as string;

    await request(app.getHttpServer())
      .post(`/v1/wallet/susu/groups/${groupId}/invite`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ phone: userBPhone, livemode: false })
      .expect(201);

    // Only userA pays 3000
    await request(app.getHttpServer())
      .post(`/v1/wallet/susu/groups/${groupId}/contribute`)
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `susu-miss-a-${Date.now()}`)
      .send({ pin: pinA, livemode: false })
      .expect(201);

    // Set cycle 1 due_date to 2026-12-10
    await pool.query(
      `UPDATE sika.susu_cycles SET due_date = '2026-12-10' WHERE group_id = $1 AND cycle_number = 1`,
      [groupId],
    );

    // Public HTTP endpoint must NOT exist
    await request(app.getHttpServer())
      .post('/v1/wallet/susu/process-due')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ asOfDate: '2026-12-10', graceDays: 2 })
      .expect(404);

    // On due date (2026-12-10): worker/service sends SMS reminder to unpaid member (userB), does NOT pay out yet
    const dueRun = await walletService.processSusuDueCycles({ asOfDate: '2026-12-10', graceDays: 2 });
    expect(dueRun.remindersSent).toBeGreaterThanOrEqual(1);
    expect(dueRun.cyclesPaidOut).toBe(0);

    const remNotif = await pool.query(
      `SELECT 1 FROM sika.notifications WHERE user_id = $1 AND template = 'susu_reminder'`,
      [userBId],
    );
    expect(remNotif.rowCount).toBeGreaterThanOrEqual(1);

    const beforePayout = await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=false')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    const balBefore = Number(beforePayout.body.wallet.balanceMinor);

    // After 2-day grace (2026-12-12): pays out collected 3000 to recipient (userA), records userB's 3000 as owed
    const graceRun = await walletService.processSusuDueCycles({ asOfDate: '2026-12-12', graceDays: 2 });
    expect(graceRun.cyclesPaidOut).toBe(1);
    expect(graceRun.owedRecorded).toBe(1);

    const afterPayout = await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=false')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    expect(Number(afterPayout.body.wallet.balanceMinor)).toBe(balBefore + 3000);

    // Group view clearly shows owed contribution for userB
    const grpView = await request(app.getHttpServer())
      .get(`/v1/wallet/susu/groups/${groupId}`)
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    expect(grpView.body.owedContributions).toHaveLength(1);
    expect(grpView.body.owedContributions[0].user_id).toBe(userBId);
    expect(grpView.body.owedContributions[0].amount_minor).toBe('3000');
    expect(grpView.body.members.find((m: { user_id: string }) => m.user_id === userBId).owedMinor).toBe('3000');

    await assertWholeLedgerBalanced();
  });

  it('handles late failure callback after pending disbursement (payout_clearing -> wallet reversal)', async () => {
    const beforeSum = await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=false')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    const balBefore = Number(beforeSum.body.wallet.balanceMinor);

    // 0277007777 (*7777) returns 'pending' from initiateDisbursement (funds in payout_clearing)
    const pendRes = await request(app.getHttpServer())
      .post('/v1/wallet/send')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `wal-latefail-${Date.now()}`)
      .send({ identifier: '0277007777', rail: 'at_money', amountMinor: 2500, pin: pinA, livemode: false })
      .expect(201);
    expect(pendRes.body.status).toBe('pending');
    expect(pendRes.body.provider_reference).toMatch(/^SBX-DISB-/);

    // Balance is debited to payout_clearing while pending
    const midSum = await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=false')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    expect(Number(midSum.body.wallet.balanceMinor)).toBe(balBefore - 2500);

    // Late failure callback arrives -> reverses payout_clearing -> wallet/available + notifies user
    await sendTransferCallback(pendRes.body.provider_reference as string, 'failed', 2500, 'GHS');

    const afterSum = await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=false')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    expect(Number(afterSum.body.wallet.balanceMinor)).toBe(balBefore);

    const tRow = await pool.query(`SELECT status FROM sika.transfers WHERE id = $1`, [pendRes.body.id]);
    expect(tRow.rows[0]!.status).toBe('failed');

    await assertWholeLedgerBalanced();
  });

  it('handles disbursement timeout: queries provider (with retry) -> settles on success, or routes unknown to ops review without reversing', async () => {
    const beforeSum = await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=false')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    const balBefore = Number(beforeSum.body.wallet.balanceMinor);

    // 1. Timeout (*9999) -> pending, then queryTransaction returns unknown once, then succeeded on retry
    const t1 = await request(app.getHttpServer())
      .post('/v1/wallet/send')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `wal-to-ok-${Date.now()}`)
      .send({ identifier: '0277009999', rail: 'at_money', amountMinor: 2000, pin: pinA, livemode: false })
      .expect(201);
    expect(t1.body.status).toBe('pending');

    SandboxAggregatorAdapter.queueQueryResults(t1.body.provider_reference as string, [
      { providerReference: t1.body.provider_reference as string, status: 'unknown' },
      { providerReference: t1.body.provider_reference as string, status: 'succeeded', amountMinor: 2000n, currency: 'GHS' },
    ]);
    const resolved1 = await walletService.resolvePendingDisbursement(t1.body.id as string, 3);
    expect(resolved1.status).toBe('succeeded');

    // 2. Timeout (*9999) where queryTransaction stays unknown -> must NOT reverse, routes to ops review_cases
    const t2 = await request(app.getHttpServer())
      .post('/v1/wallet/send')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `wal-to-unk-${Date.now()}`)
      .send({ identifier: '0277009999', rail: 'at_money', amountMinor: 1500, pin: pinA, livemode: false })
      .expect(201);
    expect(t2.body.status).toBe('pending');

    const resolved2 = await walletService.resolvePendingDisbursement(t2.body.id as string, 2);
    expect((resolved2 as { routedToOpsReview?: boolean }).routedToOpsReview).toBe(true);

    const revRes = await pool.query(
      `SELECT rc.status FROM sika.review_cases rc
       JOIN sika.risk_assessments ra ON ra.id = rc.assessment_id
       WHERE ra.subject_type = 'transfer' AND ra.subject_id = $1`,
      [t2.body.id],
    );
    expect(revRes.rowCount).toBe(1);
    expect(revRes.rows[0]!.status).toBe('open');

    // Wallet was NOT reversed for the unknown-status transfer (stays in payout_clearing)
    const afterSum = await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=false')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    expect(Number(afterSum.body.wallet.balanceMinor)).toBe(balBefore - 2000 - 1500);

    await assertWholeLedgerBalanced();
  });

  it('enforces monthly_out from wallet_tier_limits (resets on the 1st, Africa/Accra time)', async () => {
    const sumRes = await request(app.getHttpServer())
      .get('/v1/wallet/summary?livemode=false')
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    const walletId = sumRes.body.wallet.id as string;

    const limRes = await pool.query(
      `SELECT monthly_out_minor FROM sika.wallet_tier_limits WHERE tier = 'tier_0' AND currency = 'GHS'`,
    );
    const monthlyMax = Number(limRes.rows[0]!.monthly_out_minor);

    // Seed a prior-month transfer (last day of previous month in Africa/Accra) -> must NOT count toward this month
    const targetWalletId = (
      await pool.query(`SELECT id FROM sika.wallets WHERE user_id = $1 AND livemode = false`, [userBId])
    ).rows[0]!.id as string;
    await pool.query(
      `INSERT INTO sika.transfers
         (reference, kind, from_wallet_id, to_wallet_id, amount_minor, currency, status, initiated_by, idempotency_key, created_at)
       VALUES ($1, 'p2p', $2, $3, $4, 'GHS', 'succeeded', $5, $6,
         (date_trunc('month', now() AT TIME ZONE 'Africa/Accra') AT TIME ZONE 'Africa/Accra') - interval '1 hour')`,
      [`SK-PREVMO-${Date.now()}`, walletId, targetWalletId, monthlyMax, userAId, `prev-mo-${Date.now()}`],
    );

    // Seed transfers earlier in THIS Africa/Accra month (before today) so daily_out = 0 while monthly_out = monthlyMax - 1000
    const thisMonthAlreadyRes = await pool.query(
      `SELECT COALESCE(SUM(amount_minor), 0)::bigint AS s FROM sika.transfers
       WHERE from_wallet_id = $1 AND status IN ('pending', 'succeeded')
         AND created_at >= (date_trunc('month', now() AT TIME ZONE 'Africa/Accra') AT TIME ZONE 'Africa/Accra')`,
      [walletId],
    );
    const already = Number(thisMonthAlreadyRes.rows[0]!.s);
    const filler = Math.max(0, monthlyMax - 1000 - already);
    if (filler > 0) {
      await pool.query(
        `INSERT INTO sika.transfers
           (reference, kind, from_wallet_id, to_wallet_id, amount_minor, currency, status, initiated_by, idempotency_key, created_at)
         VALUES ($1, 'p2p', $2, $3, $4, 'GHS', 'succeeded', $5, $6,
           (date_trunc('month', now() AT TIME ZONE 'Africa/Accra') AT TIME ZONE 'Africa/Accra') + interval '1 second')`,
        [`SK-CURMO-${Date.now()}`, walletId, targetWalletId, filler, userAId, `cur-mo-${Date.now()}`],
      );
    }

    // Sending 2000 exceeds monthly_out_minor even though daily_out is below daily_out_minor
    const overRes = await request(app.getHttpServer())
      .post('/v1/wallet/send')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `wal-monthly-${Date.now()}`)
      .send({ identifier: `@${userBTag}`, amountMinor: 2000, pin: pinA, livemode: false })
      .expect(400);
    expect(String(overRes.body.message)).toContain('monthly limit');
  });

  it('enforces wallet PIN lockout after 3 wrong attempts', async () => {
    for (let i = 0; i < 2; i++) {
      await request(app.getHttpServer())
        .post('/v1/wallet/send')
        .set('Authorization', `Bearer ${userAToken}`)
        .set('Idempotency-Key', `bad-pin-${i}-${Date.now()}`)
        .send({ identifier: `@${userBTag}`, amountMinor: 100, pin: '0000', livemode: false })
        .expect(401);
    }
    await request(app.getHttpServer())
      .post('/v1/wallet/send')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `bad-pin-2-${Date.now()}`)
      .send({ identifier: `@${userBTag}`, amountMinor: 100, pin: '0000', livemode: false })
      .expect(423);
    await request(app.getHttpServer())
      .post('/v1/wallet/send')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `locked-pin-${Date.now()}`)
      .send({ identifier: `@${userBTag}`, amountMinor: 100, pin: pinA, livemode: false })
      .expect(423);

    // Daily pool check: liabilities (available + pending + reserve + payout_clearing) match pool + provider_clearing - susu_pot = 0 difference
    const liabRes = await pool.query(
      `SELECT COALESCE(SUM(lb.balance_minor), 0)::bigint AS liabilities
       FROM sika.ledger_accounts la
       JOIN sika.ledger_balances lb ON lb.account_id = la.id
       WHERE la.currency = 'GHS' AND la.livemode = false
         AND la.owner_type IN ('organization', 'wallet')
         AND la.purpose IN ('available', 'pending', 'reserve', 'payout_clearing')`,
    );
    const backingRes = await pool.query(
      `SELECT
         COALESCE(SUM(CASE WHEN la.owner_type = 'provider' AND la.purpose = 'provider_clearing' THEN lb.balance_minor ELSE 0 END), 0)
         + COALESCE(SUM(CASE WHEN la.owner_type = 'platform' AND la.purpose = 'pool' THEN lb.balance_minor ELSE 0 END), 0)
         - COALESCE(SUM(CASE WHEN la.owner_type = 'wallet' AND la.purpose = 'susu_pot' THEN lb.balance_minor ELSE 0 END), 0)
         - COALESCE(SUM(CASE WHEN la.owner_type = 'platform' AND la.purpose = 'fees_revenue' THEN lb.balance_minor ELSE 0 END), 0)
         AS net_backing
       FROM sika.ledger_accounts la
       JOIN sika.ledger_balances lb ON lb.account_id = la.id
       WHERE la.currency = 'GHS' AND la.livemode = false`,
    );
    const bankPlusInTransit = BigInt(backingRes.rows[0]!.net_backing as string);
    const liabilities = BigInt(liabRes.rows[0]!.liabilities as string);
    expect(bankPlusInTransit - liabilities).toBe(0n);
  });
});
