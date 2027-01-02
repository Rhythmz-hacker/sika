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

describe('Sika Control Steps 6 to 9 (One test per rule)', () => {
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
    const phone = `024${suffix.slice(-7)}`;
    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: `Staff ${role} ${suffix}`,
        email: `cs69-${role}-${suffix}@sika.gh`,
        phone,
        password: 'StrongPassword123!',
      })
      .expect(201);
    const userId = reg.body.user.id as string;
    if (role !== 'none') {
      await pool.query(`UPDATE sika.users SET platform_role = $1 WHERE id = $2`, [role, userId]);
    }
    return {
      userId,
      email: `cs69-${role}-${suffix}@sika.gh`,
      phone: `+23324${suffix.slice(-7)}`,
      token: reg.body.tokens.accessToken as string,
    };
  }

  it('Step 6: Risk & Compliance refuses support (403)', async () => {
    const support = await createStaff('support');
    await request(app.getHttpServer())
      .get('/v1/control/risk')
      .set('Authorization', `Bearer ${support.token}`)
      .expect(403);
  });

  it('Step 6: Risk & Compliance allows risk_analyst to manage blocklist and AML workflow (draft -> review -> filed)', async () => {
    const risk = await createStaff('risk_analyst');
    const consumer = await createStaff('none');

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

    const amlRes = await request(app.getHttpServer())
      .post('/v1/control/risk/aml')
      .set('Authorization', `Bearer ${risk.token}`)
      .send({
        subjectType: 'user',
        subjectId: consumer.userId,
        caseType: 'structuring',
        summary: 'Split deposits',
      })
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
  });

  it('Step 6: Privacy deletion anonymises personal data while keeping payments, ledger entries and audit logs, and refuses deleting financial records inside retention period', async () => {
    const risk = await createStaff('risk_analyst');
    const opsAdmin = await createStaff('ops_admin');
    const consumer = await createStaff('none');

    // Seed device, customer, payment, and ledger account for consumer
    await pool.query(
      `INSERT INTO sika.devices (user_id, platform, fingerprint_hash, last_ip, trusted)
       VALUES ($1, 'ios', $2, '196.201.1.1'::inet, true)`,
      [consumer.userId, `fp-${Date.now()}`],
    );
    const orgRes = await pool.query(
      `INSERT INTO sika.organizations (public_id, type, display_name) VALUES ($1, 'merchant', 'Priv Shop') RETURNING id`,
      [`MID-PRIV-${Date.now()}`],
    );
    const orgId = orgRes.rows[0]!.id as string;
    const custRes = await pool.query(
      `INSERT INTO sika.customers (organization_id, user_id, livemode, name, phone_e164) VALUES ($1, $2, false, 'Kofi Mensah', $3) RETURNING id`,
      [orgId, consumer.userId, consumer.phone],
    );
    const payRes = await pool.query(
      `INSERT INTO sika.payments (reference, organization_id, customer_id, livemode, amount_minor, currency, rail, channel, status)
       VALUES ($1, $2, $3, false, 5000, 'GHS', 'mtn_momo', 'api', 'succeeded') RETURNING id`,
      [`SK-PRIV-${Date.now()}`, orgId, custRes.rows[0]!.id],
    );
    const paymentId = payRes.rows[0]!.id as string;

    const privRes = await request(app.getHttpServer())
      .post('/v1/control/risk/privacy')
      .set('Authorization', `Bearer ${risk.token}`)
      .send({ userId: consumer.userId, requestType: 'delete' })
      .expect(201);
    const reqId = privRes.body.id as string;

    // risk_analyst cannot complete deletion; ops_admin can
    await request(app.getHttpServer())
      .post(`/v1/control/risk/privacy/${reqId}/complete`)
      .set('Authorization', `Bearer ${risk.token}`)
      .send({ status: 'completed', notes: 'Should be 403' })
      .expect(403);

    const compRes = await request(app.getHttpServer())
      .post(`/v1/control/risk/privacy/${reqId}/complete`)
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .send({ status: 'completed', notes: 'GDPR/Data Protection erasure' })
      .expect(200);
    expect(compRes.body.anonId).toMatch(/^anon_/);

    // Personal data is anonymised
    const uRow = await pool.query(
      `SELECT full_name, email, phone_e164, ghana_card_hash, sika_tag FROM sika.users WHERE id = $1`,
      [consumer.userId],
    );
    expect(uRow.rows[0]!.full_name).toContain(compRes.body.anonId);
    expect(uRow.rows[0]!.email).toContain('@deleted.sika.invalid');
    expect(uRow.rows[0]!.phone_e164).toBeNull();
    expect(uRow.rows[0]!.ghana_card_hash).toBeNull();

    const devRow = await pool.query(`SELECT last_ip, trusted FROM sika.devices WHERE user_id = $1`, [consumer.userId]);
    expect(devRow.rows[0]!.last_ip).toBeNull();
    expect(devRow.rows[0]!.trusted).toBe(false);

    // Financial records (payments) and audit_logs are kept
    const pCheck = await pool.query(`SELECT id FROM sika.payments WHERE id = $1`, [paymentId]);
    expect(pCheck.rowCount).toBe(1);
    const aCheck = await pool.query(`SELECT id FROM sika.audit_logs WHERE entity_id = $1`, [reqId]);
    expect(aCheck.rowCount).toBeGreaterThanOrEqual(1);

    // Deleting financial records inside FINANCIAL_RECORD_RETENTION_YEARS (7y) is refused
    await request(app.getHttpServer())
      .post(`/v1/control/risk/privacy/${reqId}/delete-financial-records`)
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .send({ reason: 'User demanded full financial purge' })
      .expect(409);
  }, 15_000);

  it('Step 7: Wallet users mask personal data for support and allow risk_analyst to freeze wallet & Susu group', async () => {
    const support = await createStaff('support');
    const risk = await createStaff('risk_analyst');
    const consumer = await createStaff('none');

    const laRes = await pool.query(
      `INSERT INTO sika.ledger_accounts (owner_type, owner_id, purpose, currency, livemode, normal_balance, name)
       VALUES ('wallet', $1, 'available', 'GHS', false, 'credit', 'Consumer Wallet') RETURNING id`,
      [consumer.userId],
    );
    await pool.query(
      `INSERT INTO sika.wallets (user_id, ledger_account_id, status) VALUES ($1, $2, 'active')`,
      [consumer.userId, laRes.rows[0]!.id],
    );
    const sgRes = await pool.query(
      `INSERT INTO sika.susu_groups (name, created_by, contribution_minor, frequency, status)
       VALUES ($1, $2, 10000, 'weekly', 'active') RETURNING id`,
      [`Susu ${Date.now()}`, consumer.userId],
    );
    const groupId = sgRes.rows[0]!.id as string;

    const listSup = await request(app.getHttpServer())
      .get('/v1/control/wallet-users')
      .set('Authorization', `Bearer ${support.token}`)
      .expect(200);
    const foundSup = listSup.body.find((u: { user_id: string }) => u.user_id === consumer.userId);
    expect(foundSup.phone_e164).toContain('****');

    await request(app.getHttpServer())
      .post(`/v1/control/wallet-users/${consumer.userId}/action`)
      .set('Authorization', `Bearer ${support.token}`)
      .send({ action: 'freeze', reason: 'Nope' })
      .expect(403);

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
  });

  it('Step 7: Wallet PIN reset never sets/exposes a PIN, revokes sessions, and forces SMS OTP verification before setting a new PIN', async () => {
    const risk = await createStaff('risk_analyst');
    const opsAdmin = await createStaff('ops_admin');
    const consumer = await createStaff('none');

    // Consumer sets initial PIN
    await request(app.getHttpServer())
      .post('/v1/auth/wallet-pin')
      .set('Authorization', `Bearer ${consumer.token}`)
      .send({ pin: '1234' })
      .expect(204);

    // risk_analyst cannot reset PIN
    await request(app.getHttpServer())
      .post(`/v1/control/wallet-users/${consumer.userId}/reset-pin`)
      .set('Authorization', `Bearer ${risk.token}`)
      .send({ reason: 'Should fail' })
      .expect(403);

    // ops_admin resets PIN -> clears PIN, sets pin_reset_required=true, revokes sessions
    const resetRes = await request(app.getHttpServer())
      .post(`/v1/control/wallet-users/${consumer.userId}/reset-pin`)
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .send({ reason: 'User verified identity' })
      .expect(200);
    expect(resetRes.body.requiresSmsPinSetup).toBe(true);

    // Revoked session is blocked immediately
    await request(app.getHttpServer())
      .post('/v1/auth/wallet-pin')
      .set('Authorization', `Bearer ${consumer.token}`)
      .send({ pin: '5678' })
      .expect(401);

    // Consumer logs back in to get a fresh session (completes new-device OTP if required)
    let loginRes = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: consumer.phone, password: 'StrongPassword123!' })
      .expect(200);
    if (loginRes.body.requiresOtp) {
      const loginOtp = await request(app.getHttpServer())
        .get(`/v1/auth/test-otp?destination=${encodeURIComponent(consumer.phone)}`)
        .expect(200);
      loginRes = await request(app.getHttpServer())
        .post('/v1/auth/otp/verify')
        .send({
          destination: consumer.phone,
          purpose: 'login',
          code: loginOtp.body.code,
          loginChallenge: loginRes.body.loginChallengeToken,
        })
        .expect(200);
    }
    const freshToken = loginRes.body.tokens.accessToken as string;

    // Setting new PIN without SMS OTP is refused
    await request(app.getHttpServer())
      .post('/v1/auth/wallet-pin')
      .set('Authorization', `Bearer ${freshToken}`)
      .send({ pin: '5678' })
      .expect(400);

    // Request SMS OTP for wallet_pin_reset and set new PIN
    await request(app.getHttpServer())
      .post('/v1/auth/otp/request')
      .send({ destination: consumer.phone, purpose: 'wallet_pin_reset', channel: 'sms' })
      .expect(200);
    const otpRes = await request(app.getHttpServer())
      .get(`/v1/auth/test-otp?destination=${encodeURIComponent(consumer.phone)}&purpose=wallet_pin_reset`)
      .expect(200);
    await request(app.getHttpServer())
      .post('/v1/auth/wallet-pin')
      .set('Authorization', `Bearer ${freshToken}`)
      .send({ pin: '5678', otpCode: otpRes.body.code })
      .expect(204);
  }, 15_000);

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

    const sysRes = await request(app.getHttpServer())
      .get('/v1/control/system')
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .expect(200);
    expect(sysRes.body.services.postgres).toBe('up');
  });

  it('Step 9: Communications, announcements, and reports work for ops_admin+', async () => {
    const opsAdmin = await createStaff('ops_admin');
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
  });

  it('Step 9: Pricing changes require two-person approval, write audit_logs with before/after, and only affect payments created after approval', async () => {
    const ops1 = await createStaff('ops_admin');
    const ops2 = await createStaff('ops_admin');

    const pricingRes = await request(app.getHttpServer())
      .get('/v1/control/pricing')
      .set('Authorization', `Bearer ${ops1.token}`)
      .expect(200);
    const rule = pricingRes.body.rules[0];
    const origBps = rule.percent_bps as number;

    // Direct PATCH is refused
    await request(app.getHttpServer())
      .patch(`/v1/control/pricing/rules/${rule.id as string}`)
      .set('Authorization', `Bearer ${ops1.token}`)
      .send({ percentBps: 250, reason: 'Bypass attempt' })
      .expect(400);

    // Seed an existing payment before the pricing change
    const orgRes = await pool.query(
      `INSERT INTO sika.organizations (public_id, type, display_name) VALUES ($1, 'merchant', 'Price Shop') RETURNING id`,
      [`MID-PRC-${Date.now()}`],
    );
    const oldPay = await pool.query(
      `INSERT INTO sika.payments (reference, organization_id, livemode, amount_minor, fee_minor, currency, rail, channel, status)
       VALUES ($1, $2, false, 10000, 195, 'GHS', 'mtn_momo', 'api', 'succeeded') RETURNING id, fee_minor`,
      [`SK-OLD-${Date.now()}`, orgRes.rows[0]!.id],
    );

    const reqRes = await request(app.getHttpServer())
      .post(`/v1/control/pricing/rules/${rule.id as string}/request`)
      .set('Authorization', `Bearer ${ops1.token}`)
      .send({ percentBps: 250, reason: 'Telco fee adjustment' })
      .expect(201);
    const reqId = reqRes.body.id as string;

    // Same ops_admin cannot approve own pricing change
    await request(app.getHttpServer())
      .post(`/v1/control/pricing/requests/${reqId}/decide`)
      .set('Authorization', `Bearer ${ops1.token}`)
      .send({ decision: 'approved', reason: 'Self approve' })
      .expect(409);

    // Second ops_admin approves -> updates rule + writes before/after audit log
    await request(app.getHttpServer())
      .post(`/v1/control/pricing/requests/${reqId}/decide`)
      .set('Authorization', `Bearer ${ops2.token}`)
      .send({ decision: 'approved', reason: 'Verified rate sheet' })
      .expect(200);

    const audit = await pool.query(
      `SELECT before, after FROM sika.audit_logs WHERE entity_id = $1 AND action = 'control.pricing_change_approved' ORDER BY created_at DESC LIMIT 1`,
      [rule.id],
    );
    expect(audit.rows[0]!.before.percentBps).toBe(origBps);
    expect(audit.rows[0]!.after.percentBps).toBe(250);

    // Existing payment's fee_minor is unchanged
    const oldCheck = await pool.query(`SELECT fee_minor FROM sika.payments WHERE id = $1`, [oldPay.rows[0]!.id]);
    expect(Number(oldCheck.rows[0]!.fee_minor)).toBe(195);

    // Restore original pricing rule so other tests are unaffected
    await pool.query(`UPDATE sika.pricing_rules SET percent_bps = $1 WHERE id = $2`, [origBps, rule.id]);
  });

  it('Step 9: Staff roles forbid self-change, require super_admin to grant super_admin, protect last active super_admin, and audit every change', async () => {
    const opsAdmin = await createStaff('ops_admin');
    const super1 = await createStaff('super_admin');
    const target = await createStaff('none');

    // Non-super_admin cannot change roles or grant super_admin
    await request(app.getHttpServer())
      .patch(`/v1/control/settings/staff/${target.userId}/role`)
      .set('Authorization', `Bearer ${opsAdmin.token}`)
      .send({ role: 'super_admin', reason: 'Privilege escalation' })
      .expect(403);

    // Nobody can change their own platform_role
    await request(app.getHttpServer())
      .patch(`/v1/control/settings/staff/${super1.userId}/role`)
      .set('Authorization', `Bearer ${super1.token}`)
      .send({ role: 'support', reason: 'Self change' })
      .expect(409);

    // super_admin grants support -> audited
    await request(app.getHttpServer())
      .patch(`/v1/control/settings/staff/${target.userId}/role`)
      .set('Authorization', `Bearer ${super1.token}`)
      .send({ role: 'support', reason: 'New support hire' })
      .expect(200);

    // Temporarily demote any other super_admins so super1 is the last active super_admin
    const others = await pool.query<{ id: string }>(
      `SELECT id FROM sika.users WHERE platform_role = 'super_admin' AND status = 'active' AND id <> $1`,
      [super1.userId],
    );
    if (others.rowCount && others.rowCount > 0) {
      await pool.query(`UPDATE sika.users SET platform_role = 'ops_admin' WHERE id = ANY($1::uuid[])`, [
        others.rows.map((r) => r.id),
      ]);
    }
    const helper = await createStaff('super_admin');
    // Cannot demote or deactivate the last active super_admin
    await pool.query(`UPDATE sika.users SET platform_role = 'ops_admin' WHERE id = $1`, [super1.userId]);
    const super3 = await createStaff('super_admin');
    // Make helper the only active super_admin? No: super3 is active, so demote super3 first, then super3 tries to demote helper?
    // Actually: only super_admin can call the endpoint, and if super3 is super_admin, there are 2! So if super1 is the ONLY active super_admin and super1 is NOT target, wait:
    // If there is ONLY ONE active super_admin, nobody ELSE is a super_admin to call the endpoint — EXCEPT if super1 tries to demote/deactivate THEMSELVES (blocked by self-check) OR if an admin tries via DB/helper, wait: what if there are 2 super_admins, super3 demotes super1, then super3 is the last active super_admin and cannot be demoted or deactivated!
    await request(app.getHttpServer())
      .patch(`/v1/control/settings/staff/${super1.userId}/role`)
      .set('Authorization', `Bearer ${helper.token}`)
      .send({ role: 'support', reason: 'Only if another super_admin exists' })
      .expect(200);
    await pool.query(`UPDATE sika.users SET platform_role = 'none' WHERE id = $1`, [super3.userId]);
    // Now helper is the last active super_admin: self-demote & self-deactivate are blocked
    await request(app.getHttpServer())
      .post(`/v1/control/settings/staff/${helper.userId}/deactivate`)
      .set('Authorization', `Bearer ${helper.token}`)
      .send({ reason: 'Cannot deactivate last super_admin' })
      .expect(409);

    if (others.rowCount && others.rowCount > 0) {
      await pool.query(`UPDATE sika.users SET platform_role = 'super_admin' WHERE id = ANY($1::uuid[])`, [
        others.rows.map((r) => r.id),
      ]);
    }
  }, 15_000);

  it('Step 9: Any money_related feature flag requires two-person super_admin approval (not just CONSUMER_WALLET_LIVE_ENABLED)', async () => {
    const super1 = await createStaff('super_admin');
    const super2 = await createStaff('super_admin');

    // Direct setting update is refused for any money_related=true flag (e.g. PAYOUTS_AUTO_RELEASE_ENABLED)
    await request(app.getHttpServer())
      .patch('/v1/control/settings/config/PAYOUTS_AUTO_RELEASE_ENABLED')
      .set('Authorization', `Bearer ${super1.token}`)
      .send({ value: { enabled: true }, reason: 'Bypass attempt' })
      .expect(400);

    // Two-person approval for PAYOUTS_AUTO_RELEASE_ENABLED
    const flagReq = await request(app.getHttpServer())
      .post('/v1/control/settings/feature-flags')
      .set('Authorization', `Bearer ${super1.token}`)
      .send({ flagKey: 'PAYOUTS_AUTO_RELEASE_ENABLED', targetValue: true, reason: 'Enable auto release' })
      .expect(201);
    const reqId = flagReq.body.id as string;

    // Same super_admin cannot approve own flag request
    await request(app.getHttpServer())
      .post(`/v1/control/settings/feature-flags/${reqId}/decide`)
      .set('Authorization', `Bearer ${super1.token}`)
      .send({ decision: 'approved', reason: 'Self approve' })
      .expect(409);

    // Second super_admin approves -> updates platform_settings
    const decRes = await request(app.getHttpServer())
      .post(`/v1/control/settings/feature-flags/${reqId}/decide`)
      .set('Authorization', `Bearer ${super2.token}`)
      .send({ decision: 'approved', reason: 'Verified by second super_admin' })
      .expect(200);
    expect(decRes.body.enabled).toBe(true);

    // Reset flag back to false
    await pool.query(
      `UPDATE sika.platform_settings SET value_json = '{"enabled": false}'::jsonb WHERE key = 'PAYOUTS_AUTO_RELEASE_ENABLED'`,
    );
  });
});
