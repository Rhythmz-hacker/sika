import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type pg from 'pg';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { PG_POOL } from '../database/database.module.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

describe('Sika Control Staff & Roles (integration)', () => {
  let app: INestApplication;
  let pool: pg.Pool;
  let redis: Redis;
  const savedFlag = process.env.STAGING_INVITE_LINK_VISIBLE;

  beforeAll(async () => {
    process.env.STAGING_INVITE_LINK_VISIBLE = 'true';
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
    process.env.STAGING_INVITE_LINK_VISIBLE = savedFlag;
    await app.close();
  });

  async function createStaff(
    role: 'support' | 'risk_analyst' | 'finance' | 'ops_admin' | 'super_admin',
  ) {
    const suffix = `${Date.now()}${Math.floor(1000 + Math.random() * 9000)}`;
    const phone = `024${suffix.slice(-7)}`;
    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: `Staff ${role} ${suffix}`,
        email: `stf-${role}-${suffix}@sika.gh`,
        phone,
        password: 'StrongPassword123!',
      })
      .expect(201);
    const userId = reg.body.user.id as string;
    await pool.query(`UPDATE sika.users SET platform_role = $1 WHERE id = $2`, [role, userId]);
    await pool.query(
      `INSERT INTO sika.staff_roles (user_id, role) VALUES ($1, $2::sika.platform_role) ON CONFLICT DO NOTHING`,
      [userId, role],
    );
    return {
      userId,
      phone: `+23324${suffix.slice(-7)}`,
      token: reg.body.tokens.accessToken as string,
    };
  }

  it('support, finance, risk_analyst and ops_admin cannot invite or change roles (403)', async () => {
    const target = await createStaff('support');
    for (const role of ['support', 'finance', 'risk_analyst', 'ops_admin'] as const) {
      const actor = await createStaff(role);
      await request(app.getHttpServer())
        .post('/v1/control/settings/staff/invite')
        .set('Authorization', `Bearer ${actor.token}`)
        .send({
          fullName: 'Blocked Invite',
          email: `blk-${role}-${Date.now()}@sika.gh`,
          phone: `054${Date.now().toString().slice(-7)}`,
          roles: ['support'],
          reason: 'Unauthorized',
        })
        .expect(403);

      await request(app.getHttpServer())
        .patch(`/v1/control/settings/staff/${target.userId}/roles`)
        .set('Authorization', `Bearer ${actor.token}`)
        .send({ roles: ['finance'], reason: 'Unauthorized' })
        .expect(403);
    }
  }, 15_000);

  it('cannot change own roles and cannot deactivate self (409)', async () => {
    const superAdmin = await createStaff('super_admin');
    await request(app.getHttpServer())
      .patch(`/v1/control/settings/staff/${superAdmin.userId}/roles`)
      .set('Authorization', `Bearer ${superAdmin.token}`)
      .send({ roles: ['support'], reason: 'Self change' })
      .expect(409);

    await request(app.getHttpServer())
      .post(`/v1/control/settings/staff/${superAdmin.userId}/deactivate`)
      .set('Authorization', `Bearer ${superAdmin.token}`)
      .send({ reason: 'Self deactivate' })
      .expect(409);
  });

  it('last active super_admin cannot be removed, demoted or deactivated', async () => {
    const solo = await createStaff('super_admin');
    const others = await pool.query<{ id: string }>(
      `SELECT id FROM sika.users WHERE platform_role = 'super_admin' AND status = 'active' AND id <> $1`,
      [solo.userId],
    );
    const otherIds = others.rows.map((r) => r.id);
    if (otherIds.length > 0) {
      await pool.query(`UPDATE sika.users SET platform_role = 'ops_admin' WHERE id = ANY($1::uuid[])`, [otherIds]);
      await pool.query(`DELETE FROM sika.staff_roles WHERE user_id = ANY($1::uuid[]) AND role = 'super_admin'`, [otherIds]);
    }

    try {
      await request(app.getHttpServer())
        .patch(`/v1/control/settings/staff/${solo.userId}/roles`)
        .set('Authorization', `Bearer ${solo.token}`)
        .send({ roles: ['support'], reason: 'Self demote' })
        .expect(409);
      await request(app.getHttpServer())
        .post(`/v1/control/settings/staff/${solo.userId}/deactivate`)
        .set('Authorization', `Bearer ${solo.token}`)
        .send({ reason: 'Last super admin' })
        .expect(409);
    } finally {
      if (otherIds.length > 0) {
        await pool.query(`UPDATE sika.users SET platform_role = 'super_admin' WHERE id = ANY($1::uuid[])`, [otherIds]);
        for (const id of otherIds) {
          await pool.query(`INSERT INTO sika.staff_roles (user_id, role) VALUES ($1, 'super_admin') ON CONFLICT DO NOTHING`, [id]);
        }
      }
    }
  });

  it('promoting to super_admin needs a second super_admin when 2+ exist', async () => {
    const super1 = await createStaff('super_admin');
    const super2 = await createStaff('super_admin');
    const candidate = await createStaff('ops_admin');

    const reqRes = await request(app.getHttpServer())
      .patch(`/v1/control/settings/staff/${candidate.userId}/roles`)
      .set('Authorization', `Bearer ${super1.token}`)
      .send({ roles: ['ops_admin', 'super_admin'], reason: 'Promote to super_admin' })
      .expect(200);
    expect(reqRes.body.status).toBe('pending_approval');
    const requestId = reqRes.body.requestId as string;

    // Same super_admin cannot approve own promotion request
    await request(app.getHttpServer())
      .post(`/v1/control/settings/staff/role-requests/${requestId}/decide`)
      .set('Authorization', `Bearer ${super1.token}`)
      .send({ decision: 'approved', reason: 'Self approve' })
      .expect(409);

    // Second super_admin approves -> candidate now has super_admin
    const decRes = await request(app.getHttpServer())
      .post(`/v1/control/settings/staff/role-requests/${requestId}/decide`)
      .set('Authorization', `Bearer ${super2.token}`)
      .send({ decision: 'approved', reason: 'Approved by second super_admin' })
      .expect(200);
    expect(decRes.body.status).toBe('approved');
    expect(decRes.body.roles).toContain('super_admin');
  });

  it('invite token: reused -> refused; expired -> refused; cancelled -> refused; never grants org access', async () => {
    const superAdmin = await createStaff('super_admin');
    const suffix = `${Date.now()}${Math.floor(100 + Math.random() * 900)}`;
    const phone = `055${suffix.slice(-7)}`;

    const invRes = await request(app.getHttpServer())
      .post('/v1/control/settings/staff/invite')
      .set('Authorization', `Bearer ${superAdmin.token}`)
      .send({
        fullName: 'Invited Finance',
        email: `inv-${suffix}@sika.gh`,
        phone,
        roles: ['finance'],
        reason: 'Finance team',
      })
      .expect(201);
    const token = invRes.body.inviteToken as string;
    const inviteeId = invRes.body.userId as string;

    // Invite token never grants organization_members access
    const orgMembers = await pool.query(`SELECT 1 FROM sika.organization_members WHERE user_id = $1`, [inviteeId]);
    expect(orgMembers.rowCount).toBe(0);

    // Accept flow: send code + accept
    await request(app.getHttpServer())
      .post('/v1/control/invite/send-code')
      .send({ token })
      .expect(200);
    const otpRes = await request(app.getHttpServer())
      .get(`/v1/auth/test-otp?destination=${encodeURIComponent(`+23355${suffix.slice(-7)}`)}&purpose=login`)
      .expect(200);
    // Note: sendInviteOtp uses purpose='signup'
    const signupOtpRes = await request(app.getHttpServer())
      .get(`/v1/auth/test-otp?destination=${encodeURIComponent(`+23355${suffix.slice(-7)}`)}&purpose=signup`)
      .expect(200);
    const code = (signupOtpRes.body.code ?? otpRes.body.code) as string;

    await request(app.getHttpServer())
      .post('/v1/control/invite/accept')
      .send({ token, otpCode: code, password: 'StrongPassword123!' })
      .expect(200);

    // Reused token -> refused
    await request(app.getHttpServer())
      .get(`/v1/control/invite/lookup?token=${encodeURIComponent(token)}`)
      .expect(400);

    // Second invite: cancelled -> refused
    const inv2 = await request(app.getHttpServer())
      .post('/v1/control/settings/staff/invite')
      .set('Authorization', `Bearer ${superAdmin.token}`)
      .send({
        fullName: 'Cancelled Staff',
        email: `can-${suffix}@sika.gh`,
        phone: `020${suffix.slice(-7)}`,
        roles: ['support'],
        reason: 'Support',
      })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/v1/control/settings/staff/invites/${inv2.body.inviteId as string}/cancel`)
      .set('Authorization', `Bearer ${superAdmin.token}`)
      .send({ reason: 'Cancelled' })
      .expect(200);
    await request(app.getHttpServer())
      .get(`/v1/control/invite/lookup?token=${encodeURIComponent(inv2.body.inviteToken as string)}`)
      .expect(400);

    // Third invite: expired -> refused
    const inv3 = await request(app.getHttpServer())
      .post('/v1/control/settings/staff/invite')
      .set('Authorization', `Bearer ${superAdmin.token}`)
      .send({
        fullName: 'Expired Staff',
        email: `exp-${suffix}@sika.gh`,
        phone: `026${suffix.slice(-7)}`,
        roles: ['support'],
        reason: 'Support',
      })
      .expect(201);
    const expHash = createHash('sha256').update(inv3.body.inviteToken as string).digest('hex');
    await pool.query(`UPDATE sika.staff_invites SET expires_at = now() - interval '1 hour' WHERE token_hash = $1`, [expHash]);
    await request(app.getHttpServer())
      .get(`/v1/control/invite/lookup?token=${encodeURIComponent(inv3.body.inviteToken as string)}`)
      .expect(400);
  }, 15_000);

  it('role change revokes the person sessions immediately', async () => {
    const superAdmin = await createStaff('super_admin');
    const staffUser = await createStaff('support');

    await request(app.getHttpServer())
      .get('/v1/control/me')
      .set('Authorization', `Bearer ${staffUser.token}`)
      .expect(200);

    await request(app.getHttpServer())
      .patch(`/v1/control/settings/staff/${staffUser.userId}/roles`)
      .set('Authorization', `Bearer ${superAdmin.token}`)
      .send({ roles: ['support', 'finance'], reason: 'Added finance access' })
      .expect(200);

    // Previous access token/session is revoked immediately
    await request(app.getHttpServer())
      .get('/v1/control/me')
      .set('Authorization', `Bearer ${staffUser.token}`)
      .expect(401);
  });

  it('finance+ops_admin multi-role still enforces maker-checker on own payout', async () => {
    const superAdmin = await createStaff('super_admin');
    const dual = await createStaff('finance');
    await request(app.getHttpServer())
      .patch(`/v1/control/settings/staff/${dual.userId}/roles`)
      .set('Authorization', `Bearer ${superAdmin.token}`)
      .send({ roles: ['finance', 'ops_admin'], reason: 'Dual role' })
      .expect(200);

    // Re-login after role change revoked sessions
    const loginRes = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: dual.phone, password: 'StrongPassword123!' })
      .expect(200);
    const otpRes = await request(app.getHttpServer())
      .get(`/v1/auth/test-otp?destination=${encodeURIComponent(dual.phone)}&purpose=login`)
      .expect(200);
    const verRes = await request(app.getHttpServer())
      .post('/v1/auth/otp/verify')
      .send({
        destination: dual.phone,
        purpose: 'login',
        code: otpRes.body.code,
        loginChallenge: loginRes.body.loginChallenge,
      })
      .expect(200);
    const dualToken = verRes.body.tokens.accessToken as string;

    const orgRes = await pool.query(
      `INSERT INTO sika.organizations (public_id, type, display_name) VALUES ($1, 'merchant', 'Dual Shop') RETURNING id`,
      [`MID-DUAL-${Date.now()}`],
    );
    const saRes = await pool.query(
      `INSERT INTO sika.settlement_accounts (organization_id, kind, rail, account_number_ciphertext, account_last4, is_default)
       VALUES ($1, 'mobile_money', 'mtn_momo', '\\x00', '1122', true) RETURNING id`,
      [orgRes.rows[0]!.id],
    );
    const poRes = await pool.query(
      `INSERT INTO sika.payouts (reference, organization_id, settlement_account_id, amount_minor, currency, requested_by)
       VALUES ($1, $2, $3, 25000, 'GHS', $4) RETURNING id`,
      [`PO-DUAL-${Date.now()}`, orgRes.rows[0]!.id, saRes.rows[0]!.id, dual.userId],
    );

    await request(app.getHttpServer())
      .post(`/v1/control/finance/payouts/${poRes.rows[0]!.id as string}/approve`)
      .set('Authorization', `Bearer ${dualToken}`)
      .send({ reason: 'Self approve attempt' })
      .expect(409);
  });

  it('finance cannot open Providers & routing or Staff & roles (403)', async () => {
    const finance = await createStaff('finance');
    await request(app.getHttpServer())
      .get('/v1/control/providers')
      .set('Authorization', `Bearer ${finance.token}`)
      .expect(403);
    await request(app.getHttpServer())
      .get('/v1/control/settings/staff')
      .set('Authorization', `Bearer ${finance.token}`)
      .expect(403);
  });
});
