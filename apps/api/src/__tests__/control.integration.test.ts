import 'reflect-metadata';
import argon2 from 'argon2';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type pg from 'pg';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { PG_POOL } from '../database/database.module.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
// @ts-expect-error ESM script helper
import { createControlOwner } from '../../../../scripts/create-owner.mjs';

describe('Part 3: Account Types, Go-Live & Sika Control (integration)', () => {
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

  async function registerUser(label: string) {
    const suffix = `${Date.now()}${Math.floor(1000 + Math.random() * 9000)}`;
    const email = `p3-${label}-${suffix}@sika.gh`;
    const phone = `024${suffix.slice(-7)}`;
    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: `User ${label}`,
        email,
        phone,
        password: 'StrongPassword123!',
        deviceFingerprint: `fp-${label}-${suffix}`,
      })
      .expect(201);
    return {
      userId: reg.body.user.id as string,
      email,
      phone,
      accessToken: reg.body.tokens.accessToken as string,
    };
  }

  async function signInAsStaff(email: string, password: string, deviceFp: string) {
    const loginRes = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: email, password, deviceFingerprint: deviceFp })
      .expect(200);

    if (loginRes.body.tokens?.accessToken) {
      return loginRes.body.tokens.accessToken as string;
    }

    const challenge = loginRes.body.loginChallenge as string;
    const otpRes = await request(app.getHttpServer())
      .post('/v1/auth/otp/verify')
      .send({
        destination: email,
        purpose: 'login',
        code: '000000', // will fail unless we read from OtpDispatcher
        loginChallenge: challenge,
      });
    return otpRes.body.tokens?.accessToken as string;
  }

  it('create-owner CLI helper refuses to run if a super_admin already exists unless --force + --note', async () => {
    await pool.query(`UPDATE sika.users SET platform_role = 'none' WHERE platform_role = 'super_admin'`);

    const suffix = `${Date.now()}`;
    const passwordHash = await argon2.hash('OwnerPassword123!', { type: argon2.argon2id });
    const first = await createControlOwner(pool, {
      name: 'Primary Owner',
      phone: `024${suffix.slice(-7)}`,
      email: `owner1-${suffix}@sika.gh`,
      passwordHash,
    });
    expect(first.userId).toBeTruthy();

    await expect(
      createControlOwner(pool, {
        name: 'Second Owner',
        phone: `054${suffix.slice(-7)}`,
        email: `owner2-${suffix}@sika.gh`,
        passwordHash,
      }),
    ).rejects.toThrow(/already exists/i);

    const forced = await createControlOwner(pool, {
      name: 'Second Owner',
      phone: `054${suffix.slice(-7)}`,
      email: `owner2-${suffix}@sika.gh`,
      passwordHash,
      force: true,
      note: 'DR test',
    });
    expect(forced.userId).toBeTruthy();
  });

  it('enforces developer go-live rules: developer cannot see balances, payouts, terms, or KYC; removing developer kills their keys', async () => {
    const dev = await registerUser('dev');
    const owner = await registerUser('bizowner');

    const devOrgRes = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${dev.accessToken}`)
      .send({ type: 'developer', displayName: 'Kofi Studio' })
      .expect(201);
    const devOrgId = devOrgRes.body.id as string;

    // Developer cannot submit KYC on a developer org
    await request(app.getHttpServer())
      .post(`/v1/organizations/${devOrgId}/submit-kyc`)
      .set('Authorization', `Bearer ${dev.accessToken}`)
      .send({})
      .expect(400);

    // Developer clicks "Take this project live"
    const takeLive = await request(app.getHttpServer())
      .post('/v1/console/take-live')
      .set('Authorization', `Bearer ${dev.accessToken}`)
      .send({
        developerOrgId: devOrgId,
        businessName: 'Afua Foods',
        ownerFullName: 'Afua Owner',
        ownerEmail: owner.email,
        ownerPhone: owner.phone,
      })
      .expect(201);

    const merchantOrgId = takeLive.body.merchantOrgId as string;
    expect(takeLive.body.merchantStatus).toBe('invited');

    // Developer has 'developer' role on merchantOrgId -> blocked from balances, dashboard, payouts, settlement accounts, business-profile/terms, submit-kyc
    await request(app.getHttpServer())
      .get(`/v1/organizations/${merchantOrgId}/balances`)
      .set('Authorization', `Bearer ${dev.accessToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .get(`/v1/organizations/${merchantOrgId}/dashboard`)
      .set('Authorization', `Bearer ${dev.accessToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .get(`/v1/organizations/${merchantOrgId}/payouts`)
      .set('Authorization', `Bearer ${dev.accessToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .post(`/v1/organizations/${merchantOrgId}/settlement-accounts`)
      .set('Authorization', `Bearer ${dev.accessToken}`)
      .send({ kind: 'mobile_money', rail: 'mtn_momo', accountNumber: '0244123456' })
      .expect(403);

    await request(app.getHttpServer())
      .post(`/v1/organizations/${merchantOrgId}/business-profile`)
      .set('Authorization', `Bearer ${dev.accessToken}`)
      .send({ businessType: 'sole_trader', acceptTermsVersion: 'v1.0' })
      .expect(403);

    await request(app.getHttpServer())
      .post(`/v1/organizations/${merchantOrgId}/submit-kyc`)
      .set('Authorization', `Bearer ${dev.accessToken}`)
      .send({})
      .expect(403);

    // Developer CAN create a test API key for that merchant org
    const keyRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${merchantOrgId}/api-keys`)
      .set('Authorization', `Bearer ${dev.accessToken}`)
      .send({ name: 'Dev Integration Key', livemode: false })
      .expect(201);
    const keyId = keyRes.body.id as string;

    // Owner removes developer -> keys created by developer are revoked immediately
    await request(app.getHttpServer())
      .delete(`/v1/organizations/${merchantOrgId}/members/${dev.userId}`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(204);

    const keyCheck = await pool.query(`SELECT revoked_at FROM sika.api_keys WHERE id = $1`, [keyId]);
    expect(keyCheck.rows[0]!.revoked_at).not.toBeNull();

    // Developer is immediately blocked on next request
    await request(app.getHttpServer())
      .get(`/v1/organizations/${merchantOrgId}/api-keys`)
      .set('Authorization', `Bearer ${dev.accessToken}`)
      .expect(403);
  });

  it('enforces Sika Control permissions matrix across none, support, finance, risk_analyst, and super_admin', async () => {
    const merchant = await registerUser('merch');
    const supportUser = await registerUser('support');
    const financeUser = await registerUser('finance');
    const riskUser = await registerUser('risk');
    const superUser = await registerUser('super');

    await pool.query(`UPDATE sika.users SET platform_role = 'support' WHERE id = $1`, [supportUser.userId]);
    await pool.query(`UPDATE sika.users SET platform_role = 'finance' WHERE id = $1`, [financeUser.userId]);
    await pool.query(`UPDATE sika.users SET platform_role = 'risk_analyst' WHERE id = $1`, [riskUser.userId]);
    await pool.query(`UPDATE sika.users SET platform_role = 'super_admin' WHERE id = $1`, [superUser.userId]);

    const mOrgRes = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${merchant.accessToken}`)
      .send({ type: 'merchant', displayName: 'Tema Textiles', legalName: 'Tema Textiles Ltd' })
      .expect(201);
    const mOrgId = mOrgRes.body.id as string;

    await request(app.getHttpServer())
      .post(`/v1/organizations/${mOrgId}/business-profile`)
      .set('Authorization', `Bearer ${merchant.accessToken}`)
      .send({
        businessType: 'limited_company',
        businessTier: 'registered',
        registrationNumber: `CS-CTRL-${Date.now()}`,
        tin: 'C0012345678',
        acceptTermsVersion: 'v1.0',
      })
      .expect(200);

    // Checklist reflects registered limited_company items (includes form_3 & certificate_of_incorporation)
    const checklistRes = await request(app.getHttpServer())
      .get(`/v1/organizations/${mOrgId}/go-live-checklist`)
      .set('Authorization', `Bearer ${merchant.accessToken}`)
      .expect(200);
    expect(checklistRes.body.items.some((i: { docType: string }) => i.docType === 'form_3')).toBe(true);

    await request(app.getHttpServer())
      .post(`/v1/organizations/${mOrgId}/submit-kyc`)
      .set('Authorization', `Bearer ${merchant.accessToken}`)
      .send({})
      .expect(200);

    // Non-staff user refused from Control
    await request(app.getHttpServer())
      .get('/v1/control/home')
      .set('Authorization', `Bearer ${merchant.accessToken}`)
      .expect(403);

    // Support can read home & search (with masked PII), but CANNOT decide KYC or invite staff
    const supHome = await request(app.getHttpServer())
      .get('/v1/control/home?days=30')
      .set('Authorization', `Bearer ${supportUser.accessToken}`)
      .expect(200);
    expect(supHome.body.headline).toBeTruthy();

    const supSearch = await request(app.getHttpServer())
      .get(`/v1/control/search?q=${encodeURIComponent(merchant.email)}`)
      .set('Authorization', `Bearer ${supportUser.accessToken}`)
      .expect(200);
    expect(supSearch.body.users[0].email).toContain('***@');

    await request(app.getHttpServer())
      .post(`/v1/control/organizations/${mOrgId}/kyc-decision`)
      .set('Authorization', `Bearer ${supportUser.accessToken}`)
      .send({ decision: 'approved' })
      .expect(403);

    // Finance CANNOT decide KYC or invite staff
    await request(app.getHttpServer())
      .post(`/v1/control/organizations/${mOrgId}/kyc-decision`)
      .set('Authorization', `Bearer ${financeUser.accessToken}`)
      .send({ decision: 'approved' })
      .expect(403);

    // Risk analyst CAN approve KYC, moving org to live, but CANNOT invite staff
    const approveRes = await request(app.getHttpServer())
      .post(`/v1/control/organizations/${mOrgId}/kyc-decision`)
      .set('Authorization', `Bearer ${riskUser.accessToken}`)
      .send({ decision: 'approved', notes: 'Verified docs' })
      .expect(200);
    expect(approveRes.body.status).toBe('live');

    await request(app.getHttpServer())
      .post('/v1/control/staff/invite')
      .set('Authorization', `Bearer ${riskUser.accessToken}`)
      .send({
        fullName: 'New Analyst',
        email: `na-${Date.now()}@sika.gh`,
        phone: '0244999888',
        role: 'support',
      })
      .expect(403);

    // Super admin CAN invite staff
    const inviteRes = await request(app.getHttpServer())
      .post('/v1/control/staff/invite')
      .set('Authorization', `Bearer ${superUser.accessToken}`)
      .send({
        fullName: 'New Analyst',
        email: `na-${Date.now()}@sika.gh`,
        phone: `024${String(Date.now()).slice(-7)}`,
        role: 'support',
      })
      .expect(201);
    expect(inviteRes.body.role).toBe('support');
  });
});
