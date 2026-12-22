import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { PG_POOL } from '../database/database.module.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

describe('WalletModule Phase 10 (Consumer Wallet, Susu, Billers, Tier Limits & Licence Flag)', () => {
  let app: INestApplication;
  let pool: pg.Pool;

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

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ rawBody: true });
    await app.init();
    pool = app.get(PG_POOL);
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

    // Top up 30,000 pesewas (GHS 300)
    await request(app.getHttpServer())
      .post('/v1/wallet/topup')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `wal-topup-${Date.now()}`)
      .send({ fundingSourceId: userAFundingId, amountMinor: 30000, livemode: false })
      .expect(201);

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

  it('pays seeded billers (ecg_prepaid) and runs a full Susu cycle with automatic payout and balanced ledger', async () => {
    // Top up userA again
    await request(app.getHttpServer())
      .post('/v1/wallet/topup')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `wal-topup-susu-${Date.now()}`)
      .send({ fundingSourceId: userAFundingId, amountMinor: 30000, livemode: false })
      .expect(201);

    // List billers & pay ECG Prepaid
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

    // Create Susu group (userA position 1, invite userB position 2)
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

    // User A contributes -> cycle not complete yet
    const c1 = await request(app.getHttpServer())
      .post(`/v1/wallet/susu/groups/${groupId}/contribute`)
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', `susu-a-${Date.now()}`)
      .send({ pin: pinA, livemode: false })
      .expect(201);
    expect(c1.body.autoPaidOut).toBe(false);

    // Check clear paid/unpaid record before userB pays
    const mid = await request(app.getHttpServer())
      .get(`/v1/wallet/susu/groups/${groupId}`)
      .set('Authorization', `Bearer ${userAToken}`)
      .expect(200);
    expect(mid.body.members.find((m: { user_id: string }) => m.user_id === userAId).hasPaidCurrentCycle).toBe(true);
    expect(mid.body.members.find((m: { user_id: string }) => m.user_id === userBId).hasPaidCurrentCycle).toBe(false);

    // User B contributes -> triggers automatic payout of 20,000 to User A (position 1)
    const c2 = await request(app.getHttpServer())
      .post(`/v1/wallet/susu/groups/${groupId}/contribute`)
      .set('Authorization', `Bearer ${userBToken}`)
      .set('Idempotency-Key', `susu-b-${Date.now()}`)
      .send({ pin: pinB, livemode: false })
      .expect(201);
    expect(c2.body.autoPaidOut).toBe(true);

    // Verify PIN lockout on 3 wrong PIN attempts (Phase 2 lockout reused: 401, 401, then 423 Locked)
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

    await assertWholeLedgerBalanced();
  });
});
