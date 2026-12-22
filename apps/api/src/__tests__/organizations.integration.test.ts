import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { PG_POOL } from '../database/database.module.js';

describe('OrganizationsModule (Phase 3 integration)', () => {
  let app: INestApplication;
  let pool: pg.Pool;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
    pool = moduleRef.get(PG_POOL);
  });

  afterAll(async () => {
    await app.close();
  });

  it('completes 4-step merchant onboarding, encrypts Ghana Card & settlement accounts, and enforces org membership', async () => {
    // 1. Register owner & another user
    const ownerRes = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: 'Afua Serwaa',
        email: `afua-${Date.now()}@kitchen.gh`,
        password: 'Password123!',
      })
      .expect(201);
    const ownerToken = ownerRes.body.tokens.accessToken as string;

    const outsiderRes = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: 'Outsider User',
        email: `outsider-${Date.now()}@other.gh`,
        password: 'Password123!',
      })
      .expect(201);
    const outsiderToken = outsiderRes.body.tokens.accessToken as string;

    // Save Ghana Card (encrypted + duplicate check)
    const ghCard = `GHA-${Math.floor(100000000 + Math.random() * 899999999)}-1`;
    await request(app.getHttpServer())
      .post('/v1/users/me/ghana-card')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ ghanaCardNumber: ghCard })
      .expect(200);

    // Outsider cannot reuse the same Ghana Card
    await request(app.getHttpServer())
      .post('/v1/users/me/ghana-card')
      .set('Authorization', `Bearer ${outsiderToken}`)
      .send({ ghanaCardNumber: ghCard })
      .expect(409);

    // 2. Create organization
    const orgRes = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        type: 'merchant',
        displayName: "Afua's Kitchen",
        category: 'food_and_drink',
      })
      .expect(201);

    const orgId = orgRes.body.id as string;
    expect(orgRes.body.publicId).toMatch(/^MID-\d{6}$/);
    expect(orgRes.body.status).toBe('test_only');

    // Balances initialized to 0 in test mode
    const balRes = await request(app.getHttpServer())
      .get(`/v1/organizations/${orgId}/balances`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    expect(balRes.body.balances.available.balanceMinor).toBe('0');

    // Outsider is blocked from accessing org
    await request(app.getHttpServer())
      .get(`/v1/organizations/${orgId}`)
      .set('Authorization', `Bearer ${outsiderToken}`)
      .expect(403);

    // 3. Business profile + terms acceptance (non-sole-trader requires reg number)
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/business-profile`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ businessType: 'limited_company' })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/business-profile`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        businessType: 'limited_company',
        registrationNumber: 'CS123456789',
        city: 'Accra',
        region: 'Greater Accra',
        expectedMonthlyVolumeMinor: 5000000,
        acceptTermsVersion: '2026-01',
      })
      .expect(200);

    // 4. Settlement accounts (MoMo normalized + encrypted, default atomically switched)
    const sa1 = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/settlement-accounts`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        kind: 'mobile_money',
        rail: 'mtn_momo',
        accountNumber: '0244123456',
        isDefault: true,
      })
      .expect(201);
    expect(sa1.body.accountLast4).toBe('3456');
    expect(sa1.body.isDefault).toBe(true);
    expect(sa1.body.resolvedName).toContain('3456');

    const sa2 = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/settlement-accounts`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        kind: 'bank',
        bankCode: 'GCB',
        accountNumber: '1234567890123',
        isDefault: true,
      })
      .expect(201);
    expect(sa2.body.isDefault).toBe(true);

    // Verify raw account number is NOT stored plaintext
    const rawSa = await pool.query(
      'SELECT account_number_ciphertext FROM sika.settlement_accounts WHERE id = $1',
      [sa2.body.id],
    );
    expect((rawSa.rows[0]!.account_number_ciphertext as Buffer).toString('utf8')).not.toContain(
      '1234567890123',
    );

    // 5. KYC document + submit for review
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/kyc-documents`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        docType: 'business_registration',
        storageKey: `kyc/${orgId}/reg.pdf`,
        sha256: 'abc123def456',
      })
      .expect(201);

    const submitRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/submit-kyc`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    expect(submitRes.body.status).toBe('in_review');

    const orgDetail = await request(app.getHttpServer())
      .get(`/v1/organizations/${orgId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    expect(orgDetail.body.status).toBe('in_review');
    expect(orgDetail.body.settlementAccounts).toHaveLength(2);
    expect(orgDetail.body.kycDocuments).toHaveLength(1);
  });
});
