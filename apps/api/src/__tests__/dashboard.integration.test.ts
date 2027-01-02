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

describe('DashboardModule (Part 2 integration)', () => {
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

  async function createMerchantOrg(label: string) {
    const suffix = `${Date.now()}${Math.floor(1000 + Math.random() * 9000)}`;
    const email = `dash-${label}-${suffix}@sika.gh`;
    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: `Owner ${label}`, email, password: 'Password123!' })
      .expect(201);
    const token = reg.body.tokens.accessToken as string;
    const userId = reg.body.user.id as string;

    const orgRes = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${token}`)
      .send({
        type: 'merchant',
        displayName: `Shop ${label}`,
        legalName: `Shop ${label} Ltd`,
        businessType: 'sole_trader',
      })
      .expect(201);

    const orgId = orgRes.body.id as string;
    return { token, userId, orgId };
  }

  it('computes exact pesewa chart totals, 100%-summed network mix, success rate, payouts, and busiest hours, and isolates orgs + test/live', async () => {
    const orgA = await createMerchantOrg('A');
    const orgB = await createMerchantOrg('B');

    // Create a settlement account for Org A so we can insert a paid live payout
    const saRes = await pool.query(
      `INSERT INTO sika.settlement_accounts (organization_id, kind, bank_code, account_number_ciphertext, account_last4, is_default)
       VALUES ($1, 'bank', 'GCB', '\\x00', '1234', true)
       RETURNING id`,
      [orgA.orgId],
    );
    const settlementAccountId = saRes.rows[0].id as string;

    // Determine today's date in Africa/Accra (UTC+0) at 10:00 and 14:00
    const nowRes = await pool.query(
      `SELECT to_char((now() AT TIME ZONE 'Africa/Accra')::date, 'YYYY-MM-DD') AS today_str`,
    );
    const todayStr = nowRes.rows[0].today_str as string;
    const ts10 = `${todayStr}T10:15:00Z`;
    const ts14 = `${todayStr}T14:30:00Z`;

    // Seed 3 LIVE payments for Org A:
    // 1) mtn_momo succeeded: 25000 pesewas at 10:15
    // 2) telecel_cash succeeded: 15000 pesewas at 14:30
    // 3) card_visa failed: 10000 pesewas at 14:30
    // (3 payments -> 33.3% each -> largest-remainder must sum to 100%)
    const pay1 = await pool.query(
      `INSERT INTO sika.payments (reference, organization_id, livemode, amount_minor, currency, rail, channel, status, created_at)
       VALUES ($1, $2, true, 25000, 'GHS', 'mtn_momo', 'api', 'initiated', $3)
       RETURNING id`,
      [`SK-DASH-1-${Date.now()}`, orgA.orgId, ts10],
    );
    await pool.query(`UPDATE sika.payments SET status = 'pending' WHERE id = $1`, [pay1.rows[0].id]);
    await pool.query(`UPDATE sika.payments SET status = 'succeeded' WHERE id = $1`, [pay1.rows[0].id]);

    const pay2 = await pool.query(
      `INSERT INTO sika.payments (reference, organization_id, livemode, amount_minor, currency, rail, channel, status, created_at)
       VALUES ($1, $2, true, 15000, 'GHS', 'telecel_cash', 'api', 'initiated', $3)
       RETURNING id`,
      [`SK-DASH-2-${Date.now()}`, orgA.orgId, ts14],
    );
    await pool.query(`UPDATE sika.payments SET status = 'pending' WHERE id = $1`, [pay2.rows[0].id]);
    await pool.query(`UPDATE sika.payments SET status = 'succeeded' WHERE id = $1`, [pay2.rows[0].id]);

    const pay3 = await pool.query(
      `INSERT INTO sika.payments (reference, organization_id, livemode, amount_minor, currency, rail, channel, status, created_at)
       VALUES ($1, $2, true, 10000, 'GHS', 'card_visa', 'api', 'initiated', $3)
       RETURNING id`,
      [`SK-DASH-3-${Date.now()}`, orgA.orgId, ts14],
    );
    await pool.query(`UPDATE sika.payments SET status = 'pending' WHERE id = $1`, [pay3.rows[0].id]);
    await pool.query(`UPDATE sika.payments SET status = 'failed' WHERE id = $1`, [pay3.rows[0].id]);

    // Seed 1 succeeded refund of 5000 pesewas on pay1
    const ref1 = await pool.query(
      `INSERT INTO sika.refunds (reference, payment_id, amount_minor, currency, status, created_at)
       VALUES ($1, $2, 5000, 'GHS', 'pending', $3)
       RETURNING id`,
      [`RF-DASH-${Date.now()}`, pay1.rows[0].id, ts10],
    );
    await pool.query(`UPDATE sika.refunds SET status = 'succeeded' WHERE id = $1`, [ref1.rows[0].id]);

    // Seed 1 paid payout of 12000 pesewas for Org A
    const po1 = await pool.query(
      `INSERT INTO sika.payouts (reference, organization_id, settlement_account_id, amount_minor, currency, status, created_at)
       VALUES ($1, $2, $3, 12000, 'GHS', 'pending', $4)
       RETURNING id`,
      [`PO-DASH-${Date.now()}`, orgA.orgId, settlementAccountId, ts14],
    );
    await pool.query(`UPDATE sika.payouts SET status = 'processing' WHERE id = $1`, [po1.rows[0].id]);
    await pool.query(`UPDATE sika.payouts SET status = 'paid' WHERE id = $1`, [po1.rows[0].id]);

    // Seed 1 TEST-mode payment for Org A (at_money 99900 pesewas) — must NOT leak into live
    const payTest = await pool.query(
      `INSERT INTO sika.payments (reference, organization_id, livemode, amount_minor, currency, rail, channel, status, created_at)
       VALUES ($1, $2, false, 99900, 'GHS', 'at_money', 'api', 'initiated', $3)
       RETURNING id`,
      [`SK-DASH-TEST-${Date.now()}`, orgA.orgId, ts10],
    );
    await pool.query(`UPDATE sika.payments SET status = 'pending' WHERE id = $1`, [payTest.rows[0].id]);
    await pool.query(`UPDATE sika.payments SET status = 'succeeded' WHERE id = $1`, [payTest.rows[0].id]);

    // 1. Query Org A LIVE dashboard (days=7)
    const liveRes = await request(app.getHttpServer())
      .get(`/v1/organizations/${orgA.orgId}/dashboard?livemode=true&days=7`)
      .set('Authorization', `Bearer ${orgA.token}`)
      .expect(200);

    const charts = liveRes.body.charts;
    expect(charts.days).toBe(7);

    // Money in vs out for today:
    // moneyIn = 25000 + 15000 = 40000
    // moneyOut = payout (12000) + refund (5000) = 17000
    const todayInOut = charts.moneyInOut.find((d: { day: string }) => d.day === todayStr);
    expect(todayInOut).toEqual({
      day: todayStr,
      moneyInMinor: '40000',
      moneyOutMinor: '17000',
    });

    // Network mix: mtn_momo (1, 25000), telecel_cash (1, 15000), cards (1, 0)
    expect(charts.networkMix).toHaveLength(3);
    const pctSum = charts.networkMix.reduce((s: number, n: { percent: number }) => s + n.percent, 0);
    expect(pctSum).toBe(100);
    expect(charts.networkMix.find((n: { rail: string }) => n.rail === 'mtn_momo')).toMatchObject({
      count: 1,
      volumeMinor: '25000',
    });
    expect(charts.networkMix.find((n: { rail: string }) => n.rail === 'telecel_cash')).toMatchObject({
      count: 1,
      volumeMinor: '15000',
    });
    expect(charts.networkMix.find((n: { rail: string }) => n.rail === 'cards')).toMatchObject({
      count: 1,
      volumeMinor: '0',
    });
    expect(charts.networkMix.find((n: { rail: string }) => n.rail === 'at_money')).toBeUndefined();

    // Success rate: 2 succeeded out of 3 attempted -> 67 per 100
    expect(charts.successRate.overallPer100).toBe(67);
    const todaySuccess = charts.successRate.series.find((s: { day: string }) => s.day === todayStr);
    expect(todaySuccess).toMatchObject({
      day: todayStr,
      attempted: 3,
      succeeded: 2,
      ratePct: 66.7,
    });

    // Payouts over time: 12000 pesewas today
    expect(charts.payoutsOverTime).toEqual([
      { day: todayStr, amountMinor: '12000', count: 1 },
    ]);

    // Busiest hours: hour 10 (1 payment, 25000), hour 14 (2 payments, 15000)
    const hr10 = charts.busiestHours.find((h: { hour: number }) => h.hour === 10);
    const hr14 = charts.busiestHours.find((h: { hour: number }) => h.hour === 14);
    expect(hr10).toMatchObject({ hour: 10, count: 1, volumeMinor: '25000' });
    expect(hr14).toMatchObject({ hour: 14, count: 2, volumeMinor: '15000' });

    // 2. Query Org A TEST dashboard — must only see at_money 99900, never live data or live payouts
    const testRes = await request(app.getHttpServer())
      .get(`/v1/organizations/${orgA.orgId}/dashboard?livemode=false&days=7`)
      .set('Authorization', `Bearer ${orgA.token}`)
      .expect(200);

    const testCharts = testRes.body.charts;
    const testToday = testCharts.moneyInOut.find((d: { day: string }) => d.day === todayStr);
    expect(testToday).toEqual({
      day: todayStr,
      moneyInMinor: '99900',
      moneyOutMinor: '0',
    });
    expect(testCharts.networkMix).toEqual([
      { rail: 'at_money', label: 'AT Money', count: 1, volumeMinor: '99900', percent: 100 },
    ]);
    expect(testCharts.payoutsOverTime).toEqual([]);
    expect(testCharts.successRate.overallPer100).toBe(100);

    // 3. Org B cannot read Org A's dashboard
    await request(app.getHttpServer())
      .get(`/v1/organizations/${orgA.orgId}/dashboard?livemode=false&days=7`)
      .set('Authorization', `Bearer ${orgB.token}`)
      .expect(403);
  });
});
