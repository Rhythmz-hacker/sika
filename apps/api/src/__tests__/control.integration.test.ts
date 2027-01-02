import 'reflect-metadata';
import argon2 from 'argon2';
import { createServer, type Server } from 'node:http';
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

const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');

function startLocalS3Stub(): Promise<{ server: Server; endpoint: string }> {
  const objects = new Map<string, Buffer>();
  const buckets = new Set<string>();
  const server = createServer((req, res) => {
    const urlPath = (req.url ?? '/').split('?')[0]!;
    const parts = urlPath.replace(/^\/+/, '').split('/');
    const bucket = parts[0] ?? '';
    const key = parts.slice(1).join('/');
    if (req.method === 'HEAD' && !key) {
      res.statusCode = buckets.has(bucket) ? 200 : 404;
      res.end();
      return;
    }
    if (req.method === 'PUT' && !key) {
      buckets.add(bucket);
      res.statusCode = 200;
      res.end();
      return;
    }
    if (req.method === 'PUT' && key) {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        objects.set(`${bucket}/${key}`, Buffer.concat(chunks));
        res.statusCode = 200;
        res.setHeader('ETag', '"stub-etag"');
        res.end();
      });
      return;
    }
    if (req.method === 'GET' && key) {
      const buf = objects.get(`${bucket}/${key}`);
      res.statusCode = buf ? 200 : 404;
      res.end(buf ?? 'Not Found');
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, endpoint: `http://127.0.0.1:${addr.port}` });
    });
  });
}

describe('Part 3: Account Types, Go-Live & Sika Control (integration)', () => {
  let app: INestApplication;
  let pool: pg.Pool;
  let redis: Redis;
  let s3Server: Server;

  beforeAll(async () => {
    const s3 = await startLocalS3Stub();
    s3Server = s3.server;
    process.env.MINIO_ENDPOINT = s3.endpoint;
    process.env.MINIO_ACCESS_KEY = 'minioadmin';
    process.env.MINIO_SECRET_KEY = 'minioadmin';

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
    await new Promise<void>((resolve) => s3Server.close(() => resolve()));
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

  async function uploadDoc(token: string, orgId: string, docType: string, expiresAt?: string) {
    const req = request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/kyc-documents`)
      .set('Authorization', `Bearer ${token}`)
      .field('docType', docType);
    if (expiresAt) req.field('expiresAt', expiresAt);
    const res = await req.attach('file', VALID_PDF, `${docType}.pdf`).expect(201);
    return res.body.id as string;
  }

  it('migration 0007 includes all new document_type enum values', async () => {
    const res = await pool.query(
      `SELECT e.enumlabel
       FROM pg_enum e
       JOIN pg_type t ON t.oid = e.enumtypid
       JOIN pg_namespace n ON n.oid = t.typnamespace
       WHERE n.nspname = 'sika' AND t.typname = 'document_type'`,
    );
    const labels = res.rows.map((r) => r.enumlabel as string);
    for (const expected of [
      'form_3',
      'form_20',
      'certificate_of_incorporation',
      'partnership_certificate',
      'beneficial_ownership',
      'sector_licence',
      'partner_agreement',
    ]) {
      expect(labels).toContain(expected);
    }
  });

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

  it('go-live checklist: starter vs registered checklists per business type', async () => {
    const owner = await registerUser('cl-types');
    const suffix = `${Date.now()}`.slice(-9);
    const orgRes = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ type: 'merchant', displayName: 'Types Shop' })
      .expect(201);
    const orgId = orgRes.body.id as string;

    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/business-profile`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        businessType: 'limited_company',
        businessTier: 'registered',
        registrationNumber: `CS-TYP-${suffix}`,
        acceptTermsVersion: 'v1.0',
      })
      .expect(200);
    const regChecklist = await request(app.getHttpServer())
      .get(`/v1/organizations/${orgId}/go-live-checklist`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(regChecklist.body.items.some((i: { docType: string }) => i.docType === 'form_3')).toBe(true);

    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/business-profile`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ businessType: 'starter', businessTier: 'starter', acceptTermsVersion: 'v1.0' })
      .expect(200);
    const starterChecklist = await request(app.getHttpServer())
      .get(`/v1/organizations/${orgId}/go-live-checklist`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(starterChecklist.body.items.some((i: { docType: string }) => i.docType === 'form_3')).toBe(false);
  });

  it('go-live checklist: per-document approve/reject with reason and business resubmits ONLY the rejected item', async () => {
    const owner = await registerUser('cl-resub');
    const risk = await registerUser('cl-resub-risk');
    await pool.query(`UPDATE sika.users SET platform_role = 'risk_analyst' WHERE id = $1`, [risk.userId]);

    const orgRes = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ type: 'merchant', displayName: 'Resubmit Shop' })
      .expect(201);
    const orgId = orgRes.body.id as string;

    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/business-profile`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ businessType: 'starter', businessTier: 'starter', acceptTermsVersion: 'v1.0' })
      .expect(200);

    const frontId = await uploadDoc(owner.accessToken, orgId, 'ghana_card_front');
    const selfieId = await uploadDoc(owner.accessToken, orgId, 'selfie');

    await request(app.getHttpServer())
      .post(`/v1/control/kyc-documents/${frontId}/decision`)
      .set('Authorization', `Bearer ${risk.accessToken}`)
      .send({ decision: 'approved' })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/v1/control/kyc-documents/${selfieId}/decision`)
      .set('Authorization', `Bearer ${risk.accessToken}`)
      .send({ decision: 'rejected', reason: 'Face is blurry' })
      .expect(200);

    // Resubmit ONLY the rejected selfie
    await uploadDoc(owner.accessToken, orgId, 'selfie');
    const checklist = await request(app.getHttpServer())
      .get(`/v1/organizations/${orgId}/go-live-checklist`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);

    const frontItem = checklist.body.items.find((i: { docType: string }) => i.docType === 'ghana_card_front');
    const selfieItem = checklist.body.items.find((i: { docType: string }) => i.docType === 'selfie');
    expect(frontItem.status).toBe('approved');
    expect(selfieItem.status).toBe('pending');
  });

  it('go-live checklist: org approval and live keys blocked until every required document is approved', async () => {
    const owner = await registerUser('cl-gate');
    const risk = await registerUser('cl-gate-risk');
    await pool.query(`UPDATE sika.users SET platform_role = 'risk_analyst' WHERE id = $1`, [risk.userId]);

    const orgRes = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ type: 'merchant', displayName: 'Gate Shop' })
      .expect(201);
    const orgId = orgRes.body.id as string;

    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/business-profile`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ businessType: 'starter', businessTier: 'starter', acceptTermsVersion: 'v1.0' })
      .expect(200);

    const docs = ['ghana_card_front', 'ghana_card_back', 'selfie', 'tin_certificate', 'proof_of_address'];
    const docIds: Record<string, string> = {};
    for (const d of docs) {
      docIds[d] = await uploadDoc(owner.accessToken, orgId, d);
    }

    // Approve only 4 of 5 -> org approval fails
    for (const d of docs.slice(0, 4)) {
      await request(app.getHttpServer())
        .post(`/v1/control/kyc-documents/${docIds[d]}/decision`)
        .set('Authorization', `Bearer ${risk.accessToken}`)
        .send({ decision: 'approved' })
        .expect(200);
    }
    await request(app.getHttpServer())
      .post(`/v1/control/organizations/${orgId}/kyc-decision`)
      .set('Authorization', `Bearer ${risk.accessToken}`)
      .send({ decision: 'approved' })
      .expect(400);

    // Approve 5th -> org approval succeeds and unlocks live keys
    await request(app.getHttpServer())
      .post(`/v1/control/kyc-documents/${docIds.proof_of_address}/decision`)
      .set('Authorization', `Bearer ${risk.accessToken}`)
      .send({ decision: 'approved' })
      .expect(200);
    const liveRes = await request(app.getHttpServer())
      .post(`/v1/control/organizations/${orgId}/kyc-decision`)
      .set('Authorization', `Bearer ${risk.accessToken}`)
      .send({ decision: 'approved' })
      .expect(200);
    expect(liveRes.body.status).toBe('live');

    const keyRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ name: 'Live Key', livemode: true })
      .expect(201);
    expect(keyRes.body.secretKey).toMatch(/^sk_live_/);
  });

  it('go-live flags: name mismatch between business name and payout account is flagged', async () => {
    const owner = await registerUser('cl-namematch');
    const orgRes = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ type: 'merchant', displayName: 'Kumasi Spices', legalName: 'Kumasi Spices Ltd' })
      .expect(201);
    const orgId = orgRes.body.id as string;

    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/business-profile`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ businessType: 'starter', businessTier: 'starter', acceptTermsVersion: 'v1.0' })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/settlement-accounts`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ kind: 'mobile_money', rail: 'mtn_momo', accountNumber: '0244123456' })
      .expect(201);
    await pool.query(
      `UPDATE sika.settlement_accounts SET resolved_name = 'Completely Different Person' WHERE organization_id = $1`,
      [orgId],
    );

    const sub = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/submit-kyc`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({})
      .expect(200);
    expect(sub.body.nameMatchFlagged).toBe(true);
  });

  it('go-live flags: duplicate Ghana Card, duplicate registration number, and duplicate payout account are each flagged', async () => {
    const suffix = `${Date.now()}`.slice(-9);
    const owner1 = await registerUser('dup-1');
    const owner2 = await registerUser('dup-2');
    const owner3 = await registerUser('dup-3');

    // 1. Duplicate Ghana Card across two orgs
    await request(app.getHttpServer())
      .post('/v1/users/me/ghana-card')
      .set('Authorization', `Bearer ${owner1.accessToken}`)
      .send({ ghanaCardNumber: `GHA-${suffix}-2` })
      .expect(200);
    await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${owner1.accessToken}`)
      .send({ type: 'merchant', displayName: 'DupCard A' })
      .expect(201);
    const orgCardB = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${owner1.accessToken}`)
      .send({ type: 'merchant', displayName: 'DupCard B' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgCardB.body.id}/business-profile`)
      .set('Authorization', `Bearer ${owner1.accessToken}`)
      .send({ businessType: 'starter', businessTier: 'starter', acceptTermsVersion: 'v1.0' })
      .expect(200);
    const subCard = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgCardB.body.id}/submit-kyc`)
      .set('Authorization', `Bearer ${owner1.accessToken}`)
      .send({})
      .expect(200);
    expect(subCard.body.duplicateFlagged).toBe(true);

    // 2. Duplicate registration number across two different users/orgs
    const regNum = `CS-DUP-${suffix}`;
    const orgRegA = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${owner2.accessToken}`)
      .send({ type: 'merchant', displayName: 'DupReg A' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgRegA.body.id}/business-profile`)
      .set('Authorization', `Bearer ${owner2.accessToken}`)
      .send({ businessType: 'limited_company', businessTier: 'registered', registrationNumber: regNum })
      .expect(200);

    const orgRegB = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${owner3.accessToken}`)
      .send({ type: 'merchant', displayName: 'DupReg B' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgRegB.body.id}/business-profile`)
      .set('Authorization', `Bearer ${owner3.accessToken}`)
      .send({ businessType: 'limited_company', businessTier: 'registered', registrationNumber: regNum })
      .expect(200);
    const subReg = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgRegB.body.id}/submit-kyc`)
      .set('Authorization', `Bearer ${owner3.accessToken}`)
      .send({})
      .expect(200);
    expect(subReg.body.duplicateFlagged).toBe(true);

    // 3. Duplicate payout account across two different users/orgs
    const orgSaA = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${owner2.accessToken}`)
      .send({ type: 'merchant', displayName: 'DupSA A' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgSaA.body.id}/settlement-accounts`)
      .set('Authorization', `Bearer ${owner2.accessToken}`)
      .send({ kind: 'mobile_money', rail: 'mtn_momo', accountNumber: '0244888999' })
      .expect(201);

    const orgSaB = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${owner3.accessToken}`)
      .send({ type: 'merchant', displayName: 'DupSA B' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgSaB.body.id}/business-profile`)
      .set('Authorization', `Bearer ${owner3.accessToken}`)
      .send({ businessType: 'starter', businessTier: 'starter' })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgSaB.body.id}/settlement-accounts`)
      .set('Authorization', `Bearer ${owner3.accessToken}`)
      .send({ kind: 'mobile_money', rail: 'mtn_momo', accountNumber: '0244888999' })
      .expect(201);
    const subSa = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgSaB.body.id}/submit-kyc`)
      .set('Authorization', `Bearer ${owner3.accessToken}`)
      .send({})
      .expect(200);
    expect(subSa.body.duplicateFlagged).toBe(true);
  });

  it('manual check-expiring endpoint is super_admin only', async () => {
    const risk = await registerUser('exp-risk');
    const superAdmin = await registerUser('exp-super');
    await pool.query(`UPDATE sika.users SET platform_role = 'risk_analyst' WHERE id = $1`, [risk.userId]);
    await pool.query(`UPDATE sika.users SET platform_role = 'super_admin' WHERE id = $1`, [superAdmin.userId]);

    await request(app.getHttpServer())
      .post('/v1/control/kyc-documents/check-expiring')
      .set('Authorization', `Bearer ${risk.accessToken}`)
      .send({})
      .expect(403);

    await request(app.getHttpServer())
      .post('/v1/control/kyc-documents/check-expiring')
      .set('Authorization', `Bearer ${superAdmin.accessToken}`)
      .send({})
      .expect(200);
  });

  it('partner application: apply, review in Control, reject and approve', async () => {
    const partner = await registerUser('partner');
    const risk = await registerUser('partner-risk');
    await pool.query(`UPDATE sika.users SET platform_role = 'risk_analyst' WHERE id = $1`, [risk.userId]);

    const pOrg = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${partner.accessToken}`)
      .send({ type: 'reseller', displayName: 'Accra Reseller Hub', legalName: 'Accra Reseller Hub Ltd' })
      .expect(201);
    const orgId = pOrg.body.id as string;

    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/business-profile`)
      .set('Authorization', `Bearer ${partner.accessToken}`)
      .send({
        businessType: 'sole_trader',
        businessTier: 'starter',
        partnerSubmerchantKycPolicy: 'Ghana Card + TIN required',
        acceptTermsVersion: 'v1.0',
      })
      .expect(200);

    // Starter reseller checklist includes partner_agreement
    const listRes = await request(app.getHttpServer())
      .get('/v1/control/developers')
      .set('Authorization', `Bearer ${risk.accessToken}`)
      .expect(200);
    expect(listRes.body.partners.some((p: { id: string }) => p.id === orgId)).toBe(true);

    // Reject partner application
    const rejRes = await request(app.getHttpServer())
      .post(`/v1/control/partners/${orgId}/decision`)
      .set('Authorization', `Bearer ${risk.accessToken}`)
      .send({ decision: 'rejected', notes: 'Unsigned partner agreement' })
      .expect(200);
    expect(rejRes.body.kycStatus).toBe('rejected');

    // Upload required docs + partner_agreement and approve
    for (const docType of [
      'ghana_card_front',
      'ghana_card_back',
      'selfie',
      'tin_certificate',
      'proof_of_address',
      'partner_agreement',
    ]) {
      const id = await uploadDoc(partner.accessToken, orgId, docType);
      await request(app.getHttpServer())
        .post(`/v1/control/kyc-documents/${id}/decision`)
        .set('Authorization', `Bearer ${risk.accessToken}`)
        .send({ decision: 'approved' })
        .expect(200);
    }

    const appRes = await request(app.getHttpServer())
      .post(`/v1/control/partners/${orgId}/decision`)
      .set('Authorization', `Bearer ${risk.accessToken}`)
      .send({ decision: 'approved', notes: 'Partner approved' })
      .expect(200);
    expect(appRes.body.status).toBe('live');
  });

  it('merchant owner invites an existing developer; developer gets live keys only after business is approved', async () => {
    const owner = await registerUser('inv-owner');
    const dev = await registerUser('inv-dev');
    const risk = await registerUser('inv-risk');
    await pool.query(`UPDATE sika.users SET platform_role = 'risk_analyst' WHERE id = $1`, [risk.userId]);

    await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${dev.accessToken}`)
      .send({ type: 'developer', displayName: 'Dev Agency' })
      .expect(201);

    const merchRes = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ type: 'merchant', displayName: 'Osu Bakery' })
      .expect(201);
    const merchId = merchRes.body.id as string;

    const invRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${merchId}/members/invite`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ email: dev.email, role: 'developer' })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/v1/organizations/invites/${invRes.body.id}/accept`)
      .set('Authorization', `Bearer ${dev.accessToken}`)
      .send({})
      .expect(200);

    // Before business is live, developer CANNOT create live keys
    await request(app.getHttpServer())
      .post(`/v1/organizations/${merchId}/api-keys`)
      .set('Authorization', `Bearer ${dev.accessToken}`)
      .send({ name: 'Live Key', livemode: true })
      .expect(403);

    // Approve business to live
    await request(app.getHttpServer())
      .post(`/v1/organizations/${merchId}/business-profile`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ businessType: 'starter', businessTier: 'starter', acceptTermsVersion: 'v1.0' })
      .expect(200);
    for (const docType of [
      'ghana_card_front',
      'ghana_card_back',
      'selfie',
      'tin_certificate',
      'proof_of_address',
    ]) {
      const id = await uploadDoc(owner.accessToken, merchId, docType);
      await request(app.getHttpServer())
        .post(`/v1/control/kyc-documents/${id}/decision`)
        .set('Authorization', `Bearer ${risk.accessToken}`)
        .send({ decision: 'approved' })
        .expect(200);
    }
    await request(app.getHttpServer())
      .post(`/v1/control/organizations/${merchId}/kyc-decision`)
      .set('Authorization', `Bearer ${risk.accessToken}`)
      .send({ decision: 'approved' })
      .expect(200);

    // Now developer CAN create live keys for the business
    const liveKeyRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${merchId}/api-keys`)
      .set('Authorization', `Bearer ${dev.accessToken}`)
      .send({ name: 'Live Key', livemode: true })
      .expect(201);
    expect(liveKeyRes.body.secretKey).toMatch(/^sk_live_/);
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

    await request(app.getHttpServer())
      .post(`/v1/organizations/${devOrgId}/submit-kyc`)
      .set('Authorization', `Bearer ${dev.accessToken}`)
      .send({})
      .expect(400);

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

    const keyRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${merchantOrgId}/api-keys`)
      .set('Authorization', `Bearer ${dev.accessToken}`)
      .send({ name: 'Dev Integration Key', livemode: false })
      .expect(201);
    const keyId = keyRes.body.id as string;

    await request(app.getHttpServer())
      .delete(`/v1/organizations/${merchantOrgId}/members/${dev.userId}`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(204);

    const keyCheck = await pool.query(`SELECT revoked_at FROM sika.api_keys WHERE id = $1`, [keyId]);
    expect(keyCheck.rows[0]!.revoked_at).not.toBeNull();

    await request(app.getHttpServer())
      .get(`/v1/organizations/${merchantOrgId}/api-keys`)
      .set('Authorization', `Bearer ${dev.accessToken}`)
      .expect(403);
  });

  it('enforces Sika Control permissions matrix across none, support, finance, risk_analyst, ops_admin, and super_admin', async () => {
    const merchant = await registerUser('merch');
    const supportUser = await registerUser('support');
    const financeUser = await registerUser('finance');
    const riskUser = await registerUser('risk');
    const opsAdminUser = await registerUser('opsadmin');
    const superUser = await registerUser('super');

    await pool.query(`UPDATE sika.users SET platform_role = 'support' WHERE id = $1`, [supportUser.userId]);
    await pool.query(`UPDATE sika.users SET platform_role = 'finance' WHERE id = $1`, [financeUser.userId]);
    await pool.query(`UPDATE sika.users SET platform_role = 'risk_analyst' WHERE id = $1`, [riskUser.userId]);
    await pool.query(`UPDATE sika.users SET platform_role = 'ops_admin' WHERE id = $1`, [opsAdminUser.userId]);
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
        businessType: 'starter',
        businessTier: 'starter',
        acceptTermsVersion: 'v1.0',
      })
      .expect(200);

    for (const docType of [
      'ghana_card_front',
      'ghana_card_back',
      'selfie',
      'tin_certificate',
      'proof_of_address',
    ]) {
      const id = await uploadDoc(merchant.accessToken, mOrgId, docType);
      await request(app.getHttpServer())
        .post(`/v1/control/kyc-documents/${id}/decision`)
        .set('Authorization', `Bearer ${riskUser.accessToken}`)
        .send({ decision: 'approved' })
        .expect(200);
    }

    await request(app.getHttpServer())
      .post(`/v1/organizations/${mOrgId}/submit-kyc`)
      .set('Authorization', `Bearer ${merchant.accessToken}`)
      .send({})
      .expect(200);

    // none refused
    await request(app.getHttpServer())
      .get('/v1/control/home')
      .set('Authorization', `Bearer ${merchant.accessToken}`)
      .expect(403);

    // support reads home & search (masked PII) but refused KYC decision & suspend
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

    // finance refused KYC decision & suspend
    await request(app.getHttpServer())
      .post(`/v1/control/organizations/${mOrgId}/kyc-decision`)
      .set('Authorization', `Bearer ${financeUser.accessToken}`)
      .send({ decision: 'approved' })
      .expect(403);

    // risk_analyst approves KYC, refused staff/invite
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

    // ops_admin can suspend/reactivate merchant, but refused staff/invite
    await request(app.getHttpServer())
      .post(`/v1/control/merchants/${mOrgId}/status`)
      .set('Authorization', `Bearer ${opsAdminUser.accessToken}`)
      .send({ status: 'suspended', reason: 'Risk review' })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/v1/control/merchants/${mOrgId}/status`)
      .set('Authorization', `Bearer ${opsAdminUser.accessToken}`)
      .send({ status: 'live', reason: 'Cleared' })
      .expect(200);
    await request(app.getHttpServer())
      .post('/v1/control/staff/invite')
      .set('Authorization', `Bearer ${opsAdminUser.accessToken}`)
      .send({
        fullName: 'New Analyst',
        email: `na2-${Date.now()}@sika.gh`,
        phone: '0244999887',
        role: 'support',
      })
      .expect(403);

    // super_admin can invite staff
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
