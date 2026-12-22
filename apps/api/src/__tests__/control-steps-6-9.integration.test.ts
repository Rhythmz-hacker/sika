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

describe('Sika Control Steps 6 to 9 (Risk, Wallets/Susu, Providers/System, Comms/Pricing/Settings)', () => {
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

  async function createStaff(
    role: 'none' | 'support' | 'risk_analyst' | 'finance' | 'ops_admin' | 'super_admin',
  ) {
    const suffix = `${Date.now()}${Math.floor(1000 + Math.random() * 9000)}`;
    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: `Staff ${role} ${suffix}`,
        email: `cs69-${role}-${suffix}@sika.gh`,
        phone: `024${suffix.slice(-7)}`,
        password: 'StrongPassword123!',
      })
      .expect(201);
    const userId = reg.body.user.id as string;
    if (role !== 'none') {
      await pool.query(`UPDATE sika.users SET platform_role = $1 WHERE id = $2`, [role, userId]);
    }
    return { userId, token: reg.body.tokens.accessToken as string };
  }

  it('Step 6: Risk & Compliance enforces risk_analyst+ role, blocklist, AML workflow, and ops_admin+ privacy completion', async () => {
    const support = await createStaff('support');
    const risk = await createStaff('risk_analyst');
    const opsAdmin = await createStaff('ops_admin');
    const consumer = await createStaff('none');

    // support is refused on Risk & Compliance
    await request(app.getHttpServer())
      .get('/v1/control/risk')
      .set('Authorization', `Bearer ${support.token}`)
      .expect(403);

    // risk_analyst reads overview
    await request(app.getHttpServer())
      .get('/v1/control/risk')
      .set('Authorization', `Bearer ${risk.token}`)
      .expect(200);

    // Add + expire blocklist entry
    const blRes = await request(app.getHttpServer())
      .post('/v1/control/risk/blocklist')
      .set('Authorization', `Bearer ${risk.token}`)
      .send({ kind: 'phone', valueHash: `hash-${Date.now()}`, reason: 'Fraud ring' })
      .expect(201);
    await request(app.getHttpServer())
      .delete(`/v1/control/risk/blocklist/${blRes.body.id as string}`)
      .set('Authorization', `Bearer ${risk.token}`)
      .send({ reason: 'False positive' })
      .expect(200);

    // AML case workflow: draft -> review -> filed
    const amlRes = await request(app.getHttpServer())
      .post('/v1/control/risk/aml')
      .set('Authorization', `Bearer ${risk.token}`)
      .send({ subjectType: 'user', subjectId: consumer.userId, caseType: 'structuring', summary: 'Split deposits' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/v1/control/risk/aml/${amlRes.body.id as string}/advance`)
      .set('Authorization', `Bearer ${risk.token}`)
      .send({ status: 'review', reason: 'Analyst reviewed' })
      .expect(200);
    const filedRes = await request(app.getHttpServer())
      .post(`/v1/control/risk/aml/${amlRes.body.id as string}/advance`)
      .set('Authorization', `Bearer ${risk.token}`)
      .send({ status: 'filed', reason: 'Filed STR' })
      .expect(200);
    expect(filedRes.body.status).toBe('filed');

    // Privacy request: risk_analyst can create, only ops_admin+ can complete
    const privRes = await request(app.getHttpServer())
      .post('/v1/control/risk/privacy')
      .set('Authorization', `Bearer ${risk.token}`)
      .send({ userId: consumer.userId, requestType: 'export' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/v1/control/risk/privacy/${privRes.body.id as string}/complete`)
      .set('Authorization', `Bearer ${risk.token}`)
      .send({ status: 'completed', notes: 'Should be 403' })
      .expect(403);
    await request(app.getHttpServer())
      .post(`/v1/control/risk/privacy/${privRes.body.id as string}/complete`)
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .send({ status: 'completed', notes: 'Export delivered' })
      .expect(200);
  }, 15_000);

  it('Step 7: Wallet users & Susu mask personal data for support, allow risk_analyst freeze/tier, and require ops_admin for PIN reset', async () => {
    const support = await createStaff('support');
    const risk = await createStaff('risk_analyst');
    const opsAdmin = await createStaff('ops_admin');
    const consumer = await createStaff('none');

    const laRes = await pool.query(
      `INSERT INTO sika.ledger_accounts (owner_type, owner_id, purpose, currency, livemode, normal_balance, name)
       VALUES ('wallet', $1, 'available', 'GHS', false, 'credit', 'Consumer Wallet') RETURNING id`,
      [consumer.userId],
    );
    await pool.query(
      `INSERT INTO sika.wallets (user_id, ledger_account_id, status)
       VALUES ($1, $2, 'active')`,
      [consumer.userId, laRes.rows[0]!.id],
    );

    const sgRes = await pool.query(
      `INSERT INTO sika.susu_groups (name, created_by, contribution_minor, frequency, status)
       VALUES ($1, $2, 10000, 'weekly', 'active') RETURNING id`,
      [`Susu ${Date.now()}`, consumer.userId],
    );
    const groupId = sgRes.rows[0]!.id as string;

    // support sees masked phone/email
    const listSup = await request(app.getHttpServer())
      .get('/v1/control/wallet-users')
      .set('Authorization', `Bearer ${support.token}`)
      .expect(200);
    const foundSup = listSup.body.find((u: { user_id: string }) => u.user_id === consumer.userId);
    expect(foundSup.phone_e164).toContain('****');

    // support cannot freeze wallet
    await request(app.getHttpServer())
      .post(`/v1/control/wallet-users/${consumer.userId}/action`)
      .set('Authorization', `Bearer ${support.token}`)
      .send({ action: 'freeze', reason: 'Nope' })
      .expect(403);

    // risk_analyst can freeze wallet & Susu group, but cannot reset PIN
    await request(app.getHttpServer())
      .post(`/v1/control/wallet-users/${consumer.userId}/action`)
      .set('Authorization', `Bearer ${risk.token}`)
      .send({ action: 'freeze', reason: 'Suspicious activity' })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/v1/control/susu/${groupId}/freeze`)
      .set('Authorization', `Bearer ${risk.token}`)
      .send({ freeze: true, reason: 'Dispute in group' })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/v1/control/wallet-users/${consumer.userId}/reset-pin`)
      .set('Authorization', `Bearer ${risk.token}`)
      .send({ reason: 'Should fail' })
      .expect(403);

    // ops_admin resets PIN
    await request(app.getHttpServer())
      .post(`/v1/control/wallet-users/${consumer.userId}/reset-pin`)
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .send({ reason: 'User verified identity' })
      .expect(200);
  });

  it('Step 8: Providers, routing, circuit breaker, developer traffic, and system health require ops_admin+', async () => {
    const finance = await createStaff('finance');
    const opsAdmin = await createStaff('ops_admin');

    await request(app.getHttpServer())
      .get('/v1/control/providers')
      .set('Authorization', `Bearer ${finance.token}`)
      .expect(403);
    await request(app.getHttpServer())
      .get('/v1/control/system')
      .set('Authorization', `Bearer ${finance.token}`)
      .expect(403);

    const provRes = await request(app.getHttpServer())
      .get('/v1/control/providers')
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .expect(200);
    const providerId = provRes.body.providers[0].id as string;

    // Toggle circuit breaker off then back on
    await request(app.getHttpServer())
      .post(`/v1/control/providers/${providerId}/breaker`)
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .send({ active: false, reason: 'High timeout rate' })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/v1/control/providers/${providerId}/breaker`)
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .send({ active: true, reason: 'Recovered' })
      .expect(200);

    await request(app.getHttpServer())
      .get('/v1/control/developers/traffic')
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .expect(200);

    const sysRes = await request(app.getHttpServer())
      .get('/v1/control/system')
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .expect(200);
    expect(sysRes.body.services.postgres).toBe('up');
  });

  it('Step 9: Communications, Reports, Pricing, Settings, and two-person super_admin feature flag approval', async () => {
    const opsAdmin = await createStaff('ops_admin');
    const super1 = await createStaff('super_admin');
    const super2 = await createStaff('super_admin');
    const target = await createStaff('none');

    // Comms + announcements (ops_admin+)
    await request(app.getHttpServer())
      .post('/v1/control/communications/templates')
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .send({ key: `otp_sms_${Date.now()}`, channel: 'sms', body: 'Your Sika code is {{code}}' })
      .expect(201);
    await request(app.getHttpServer())
      .post('/v1/control/communications/announcements')
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .send({ title: 'Scheduled Maintenance', body: 'Sunday 2am GMT', audience: 'merchants' })
      .expect(201);

    await request(app.getHttpServer())
      .get('/v1/control/reports')
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .expect(200);

    await request(app.getHttpServer())
      .get('/v1/control/pricing')
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .expect(200);

    // ops_admin cannot change staff roles or feature flags (super_admin only)
    await request(app.getHttpServer())
      .patch(`/v1/control/settings/staff/${target.userId}/role`)
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .send({ role: 'support', reason: 'Should fail' })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/v1/control/settings/staff/${target.userId}/role`)
      .set('Authorization', `Bearer ${super1.token}`)
      .send({ role: 'support', reason: 'New support hire' })
      .expect(200);

    // Two-person approval for CONSUMER_WALLET_LIVE_ENABLED
    const flagReq = await request(app.getHttpServer())
      .post('/v1/control/settings/feature-flags')
      .set('Authorization', `Bearer ${super1.token}`)
      .send({ flagKey: 'CONSUMER_WALLET_LIVE_ENABLED', targetValue: true, reason: 'Licence granted' })
      .expect(201);
    const reqId = flagReq.body.id as string;

    // Same super_admin cannot approve own flag request
    await request(app.getHttpServer())
      .post(`/v1/control/settings/feature-flags/${reqId}/decide`)
      .set('Authorization', `Bearer ${super1.token}`)
      .send({ decision: 'approved', reason: 'Self approve' })
      .expect(409);

    // Second super_admin approves -> updates platform_settings + audit_logs
    const decRes = await request(app.getHttpServer())
      .post(`/v1/control/settings/feature-flags/${reqId}/decide`)
      .set('Authorization', `Bearer ${super2.token}`)
      .send({ decision: 'approved', reason: 'Verified Bank of Ghana licence' })
      .expect(200);
    expect(decRes.body.enabled).toBe(true);

    // Reset flag back to false so other tests stay isolated
    await pool.query(
      `UPDATE sika.platform_settings SET value_json = '{"enabled": false}'::jsonb WHERE key = 'CONSUMER_WALLET_LIVE_ENABLED'`,
    );
  });
});
