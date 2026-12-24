import 'reflect-metadata';
import { createServer, type Server } from 'node:http';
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

function startLocalS3Stub(): Promise<{ server: Server; endpoint: string; objects: Map<string, Buffer> }> {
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

    res.statusCode = 404;
    res.end();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, endpoint: `http://127.0.0.1:${addr.port}`, objects });
    });
  });
}

describe('OrganizationsModule & OpsModule (Phase 3 integration)', () => {
  let app: INestApplication;
  let pool: pg.Pool;
  let redis: Redis;
  let s3Stub: { server: Server; endpoint: string; objects: Map<string, Buffer> };
  const prevMinioEndpoint = process.env.MINIO_ENDPOINT;

  beforeAll(async () => {
    s3Stub = await startLocalS3Stub();
    process.env.MINIO_ENDPOINT = s3Stub.endpoint;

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
    s3Stub.server.close();
    if (prevMinioEndpoint === undefined) delete process.env.MINIO_ENDPOINT;
    else process.env.MINIO_ENDPOINT = prevMinioEndpoint;
  });

  async function createUserAndOrg(label: string) {
    const email = `${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@sika.gh`;
    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: `User ${label}`, email, password: 'Password123!' })
      .expect(201);
    const token = reg.body.tokens.accessToken as string;
    const userId = reg.body.user.id as string;

    const org = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${token}`)
      .send({ type: 'merchant', displayName: `Org ${label}` })
      .expect(201);
    return { token, userId, orgId: org.body.id as string };
  }

  async function createUser(label: string) {
    const email = `${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@sika.gh`;
    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: `User ${label}`, email, password: 'Password123!' })
      .expect(201);
    return {
      token: reg.body.tokens.accessToken as string,
      userId: reg.body.user.id as string,
    };
  }

  it('enforces organization role permissions (viewer cannot add payout account; finance can)', async () => {
    const owner = await createUserAndOrg('roles-owner');
    const viewer = await createUser('roles-viewer');
    const finance = await createUser('roles-finance');
    const outsider = await createUser('roles-outsider');

    await pool.query(
      `INSERT INTO sika.organization_members (organization_id, user_id, role, invited_by)
       VALUES ($1, $2, 'viewer', $4), ($1, $3, 'finance', $4)`,
      [owner.orgId, viewer.userId, finance.userId, owner.userId],
    );

    await request(app.getHttpServer())
      .get(`/v1/organizations/${owner.orgId}`)
      .set('Authorization', `Bearer ${outsider.token}`)
      .expect(403);

    await request(app.getHttpServer())
      .post(`/v1/organizations/${owner.orgId}/settlement-accounts`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ kind: 'mobile_money', rail: 'mtn_momo', accountNumber: '0244123456', isDefault: true })
      .expect(403);

    await request(app.getHttpServer())
      .post(`/v1/organizations/${owner.orgId}/settlement-accounts`)
      .set('Authorization', `Bearer ${finance.token}`)
      .send({ kind: 'mobile_money', rail: 'mtn_momo', accountNumber: '0244123456', isDefault: true })
      .expect(201);
  });

  it('rejects duplicate Ghana Card numbers across users', async () => {
    const u1 = await createUser('ghcard-1');
    const u2 = await createUser('ghcard-2');
    const ghCard = `GHA-${Math.floor(100000000 + Math.random() * 899999999)}-1`;

    await request(app.getHttpServer())
      .post('/v1/users/me/ghana-card')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({ ghanaCardNumber: ghCard })
      .expect(200);

    await request(app.getHttpServer())
      .post('/v1/users/me/ghana-card')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ ghanaCardNumber: ghCard })
      .expect(409);
  });

  it('enforces sole_trader vs limited_company registration_number rule', async () => {
    const owner = await createUserAndOrg('reg-rule');

    await request(app.getHttpServer())
      .post(`/v1/organizations/${owner.orgId}/business-profile`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ businessType: 'limited_company' })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/v1/organizations/${owner.orgId}/business-profile`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ businessType: 'sole_trader', city: 'Accra', region: 'Greater Accra' })
      .expect(200);
  });

  it('records terms_acceptances with document, version, IP, and user agent', async () => {
    const owner = await createUserAndOrg('terms');

    await request(app.getHttpServer())
      .post(`/v1/organizations/${owner.orgId}/business-profile`)
      .set('Authorization', `Bearer ${owner.token}`)
      .set('User-Agent', 'SikaTestAgent/1.0')
      .send({
        businessType: 'sole_trader',
        acceptTermsVersion: '2026-01',
      })
      .expect(200);

    const termsRow = await pool.query(
      `SELECT document, version, ip, user_agent FROM sika.terms_acceptances WHERE organization_id = $1`,
      [owner.orgId],
    );
    expect(termsRow.rowCount).toBe(1);
    expect(termsRow.rows[0]!.document).toBe('merchant_terms');
    expect(termsRow.rows[0]!.version).toBe('2026-01');
    expect(termsRow.rows[0]!.ip).toBeTruthy();
    expect(termsRow.rows[0]!.user_agent).toBe('SikaTestAgent/1.0');
  });

  it('enforces a single default payout account per organization', async () => {
    const owner = await createUserAndOrg('default-sa');

    await request(app.getHttpServer())
      .post(`/v1/organizations/${owner.orgId}/settlement-accounts`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ kind: 'mobile_money', rail: 'mtn_momo', accountNumber: '0244123456', isDefault: true })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/v1/organizations/${owner.orgId}/settlement-accounts`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ kind: 'bank', bankCode: 'GCB', accountNumber: '1234567890123', isDefault: true })
      .expect(201);

    const defaultCount = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM sika.settlement_accounts
       WHERE organization_id = $1 AND is_default = true AND disabled_at IS NULL`,
      [owner.orgId],
    );
    expect(defaultCount.rows[0]!.cnt).toBe(1);
  });

  it('rejects KYC files with spoofed extensions using magic-byte inspection', async () => {
    const owner = await createUserAndOrg('magic-bytes');

    await request(app.getHttpServer())
      .post(`/v1/organizations/${owner.orgId}/kyc-documents`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('docType', 'ghana_card_front')
      .attach('file', Buffer.from('not-actually-a-jpeg'), { filename: 'fake.jpg' })
      .expect(400);
  });

  it('rejects KYC files larger than 10 MB', async () => {
    const owner = await createUserAndOrg('max-size');

    const over10Mb = Buffer.alloc(10 * 1024 * 1024 + 100);
    over10Mb.write('%PDF-', 0, 'ascii');

    await request(app.getHttpServer())
      .post(`/v1/organizations/${owner.orgId}/kyc-documents`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('docType', 'business_registration')
      .attach('file', over10Mb, { filename: 'huge.pdf' })
      .expect(413);
  });

  it('uploads valid KYC PDF to private MinIO bucket with sha256 and returns short-lived signed URL', async () => {
    const owner = await createUserAndOrg('minio-upload');

    const validPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
    const expectedSha = createHash('sha256').update(validPdf).digest('hex');

    const uploadRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${owner.orgId}/kyc-documents`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('docType', 'ghana_card_front')
      .attach('file', validPdf, { filename: 'card.pdf' })
      .expect(201);

    expect(uploadRes.body.sha256).toBe(expectedSha);
    expect(s3Stub.objects.has(`sika-kyc/${uploadRes.body.storage_key as string}`)).toBe(true);

    const urlRes = await request(app.getHttpServer())
      .get(`/v1/organizations/${owner.orgId}/kyc-documents/${uploadRes.body.id as string}/url`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(urlRes.body.url).toContain('X-Amz-Expires=300');
  });

  it('blocks merchants from approving their own KYC', async () => {
    const owner = await createUserAndOrg('self-approve');

    await request(app.getHttpServer())
      .post(`/v1/organizations/${owner.orgId}/business-profile`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ businessType: 'sole_trader' })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/v1/organizations/${owner.orgId}/submit-kyc`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    await request(app.getHttpServer())
      .post(`/v1/control/organizations/${owner.orgId}/kyc-decision`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ decision: 'approved' })
      .expect(403);
  });

  it('allows risk_analyst to approve KYC, creating live ledger accounts and audit log', async () => {
    const owner = await createUserAndOrg('ops-approve');
    const analyst = await createUser('ops-analyst');
    await pool.query(`UPDATE sika.users SET platform_role = 'risk_analyst' WHERE id = $1`, [
      analyst.userId,
    ]);

    await request(app.getHttpServer())
      .post(`/v1/organizations/${owner.orgId}/business-profile`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ businessType: 'sole_trader' })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/v1/organizations/${owner.orgId}/submit-kyc`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    for (const dt of [
      'ghana_card_front',
      'ghana_card_back',
      'selfie',
      'business_registration',
      'tin_certificate',
      'proof_of_address',
    ]) {
      await pool.query(
        `INSERT INTO sika.kyc_documents (organization_id, doc_type, storage_key, sha256, status)
         VALUES ($1, $2::sika.document_type, $3, 'abc', 'approved')`,
        [owner.orgId, dt, `kyc/${owner.orgId}/${dt}.pdf`],
      );
    }

    const opsRes = await request(app.getHttpServer())
      .post(`/v1/control/organizations/${owner.orgId}/kyc-decision`)
      .set('Authorization', `Bearer ${analyst.token}`)
      .send({ decision: 'approved', notes: 'Ghana Card verified' })
      .expect(200);
    expect(opsRes.body.status).toBe('live');

    const liveAccounts = await pool.query(
      `SELECT purpose FROM sika.ledger_accounts
       WHERE owner_type = 'organization' AND owner_id = $1 AND livemode = true`,
      [owner.orgId],
    );
    expect(liveAccounts.rows.map((r) => r.purpose).sort()).toEqual(['available', 'pending', 'reserve']);

    const auditRow = await pool.query(
      `SELECT action, actor_id FROM sika.audit_logs
       WHERE organization_id = $1 AND action IN ('kyc.approved', 'control.kyc_decision')`,
      [owner.orgId],
    );
    expect(auditRow.rowCount).toBe(1);
    expect(auditRow.rows[0]!.actor_id).toBe(analyst.userId);
  });
});
