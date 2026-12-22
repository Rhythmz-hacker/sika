import 'reflect-metadata';
import { createServer, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { PG_POOL } from '../database/database.module.js';

/**
 * Lightweight local S3/MinIO HTTP server so StorageService exercises the real
 * @aws-sdk/client-s3 PutObject/HeadBucket/CreateBucket + presigned URLs in tests
 * without requiring an external Docker daemon.
 */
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
  });

  afterAll(async () => {
    await app.close();
    s3Stub.server.close();
    if (prevMinioEndpoint === undefined) delete process.env.MINIO_ENDPOINT;
    else process.env.MINIO_ENDPOINT = prevMinioEndpoint;
  });

  it('enforces onboarding, role permissions, file validation, MinIO upload, and Ops KYC approval', async () => {
    // 1. Register owner, viewer, finance, outsider, and risk_analyst
    const ts = Date.now();
    const ownerRes = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Afua Serwaa', email: `afua-${ts}@kitchen.gh`, password: 'Password123!' })
      .expect(201);
    const ownerToken = ownerRes.body.tokens.accessToken as string;
    const ownerId = ownerRes.body.user.id as string;

    const viewerRes = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Viewer User', email: `viewer-${ts}@kitchen.gh`, password: 'Password123!' })
      .expect(201);
    const viewerToken = viewerRes.body.tokens.accessToken as string;
    const viewerId = viewerRes.body.user.id as string;

    const financeRes = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Finance User', email: `finance-${ts}@kitchen.gh`, password: 'Password123!' })
      .expect(201);
    const financeToken = financeRes.body.tokens.accessToken as string;
    const financeId = financeRes.body.user.id as string;

    const outsiderRes = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Outsider User', email: `outsider-${ts}@other.gh`, password: 'Password123!' })
      .expect(201);
    const outsiderToken = outsiderRes.body.tokens.accessToken as string;

    const analystRes = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Risk Analyst', email: `analyst-${ts}@sika.gh`, password: 'Password123!' })
      .expect(201);
    const analystToken = analystRes.body.tokens.accessToken as string;
    const analystId = analystRes.body.user.id as string;
    await pool.query(`UPDATE sika.users SET platform_role = 'risk_analyst' WHERE id = $1`, [
      analystId,
    ]);

    // 2. Duplicate Ghana Card rejected
    const ghCard = `GHA-${Math.floor(100000000 + Math.random() * 899999999)}-1`;
    await request(app.getHttpServer())
      .post('/v1/users/me/ghana-card')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ ghanaCardNumber: ghCard })
      .expect(200);

    await request(app.getHttpServer())
      .post('/v1/users/me/ghana-card')
      .set('Authorization', `Bearer ${outsiderToken}`)
      .send({ ghanaCardNumber: ghCard })
      .expect(409);

    // 3. Create merchant org + add viewer & finance members
    const orgRes = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ type: 'merchant', displayName: "Afua's Kitchen", category: 'food_and_drink' })
      .expect(201);
    const orgId = orgRes.body.id as string;

    await pool.query(
      `INSERT INTO sika.organization_members (organization_id, user_id, role, invited_by)
       VALUES ($1, $2, 'viewer', $4), ($1, $3, 'finance', $4)`,
      [orgId, viewerId, financeId, ownerId],
    );

    // Outsider blocked
    await request(app.getHttpServer())
      .get(`/v1/organizations/${orgId}`)
      .set('Authorization', `Bearer ${outsiderToken}`)
      .expect(403);

    // 4. Sole trader vs company registration rule + terms_acceptances
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/business-profile`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ businessType: 'limited_company' })
      .expect(400);

    // Sole trader succeeds without registrationNumber
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/business-profile`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        businessType: 'sole_trader',
        city: 'Accra',
        region: 'Greater Accra',
        acceptTermsVersion: '2026-01',
      })
      .set('User-Agent', 'SikaTestAgent/1.0')
      .expect(200);

    const termsRow = await pool.query(
      `SELECT document, version, user_agent FROM sika.terms_acceptances WHERE organization_id = $1`,
      [orgId],
    );
    expect(termsRow.rowCount).toBe(1);
    expect(termsRow.rows[0]!.document).toBe('merchant_terms');
    expect(termsRow.rows[0]!.version).toBe('2026-01');
    expect(termsRow.rows[0]!.user_agent).toBe('SikaTestAgent/1.0');

    // 5. Role permissions + one default payout account
    // Viewer CANNOT add settlement account
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/settlement-accounts`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({ kind: 'mobile_money', rail: 'mtn_momo', accountNumber: '0244123456', isDefault: true })
      .expect(403);

    // Finance CAN add settlement account
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/settlement-accounts`)
      .set('Authorization', `Bearer ${financeToken}`)
      .send({ kind: 'mobile_money', rail: 'mtn_momo', accountNumber: '0244123456', isDefault: true })
      .expect(201);

    // Second default account atomically replaces the first
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/settlement-accounts`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ kind: 'bank', bankCode: 'GCB', accountNumber: '1234567890123', isDefault: true })
      .expect(201);

    const defaultCount = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM sika.settlement_accounts
       WHERE organization_id = $1 AND is_default = true AND disabled_at IS NULL`,
      [orgId],
    );
    expect(defaultCount.rows[0]!.cnt).toBe(1);

    // 6. KYC file upload validation (magic bytes + size) & MinIO signed URL
    // Spoofed .jpg containing plain text -> 400
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/kyc-documents`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .field('docType', 'ghana_card_front')
      .attach('file', Buffer.from('not-actually-a-jpeg'), { filename: 'fake.jpg' })
      .expect(400);

    // Oversized (> 10 MB) -> 413
    const over10Mb = Buffer.alloc(10 * 1024 * 1024 + 100);
    over10Mb.write('%PDF-', 0, 'ascii');
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/kyc-documents`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .field('docType', 'business_registration')
      .attach('file', over10Mb, { filename: 'huge.pdf' })
      .expect(413);

    // Valid PDF -> 201 + sha256 + stored in MinIO + signed URL
    const validPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
    const expectedSha = createHash('sha256').update(validPdf).digest('hex');
    const uploadRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/kyc-documents`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .field('docType', 'ghana_card_front')
      .attach('file', validPdf, { filename: 'card.pdf' })
      .expect(201);

    expect(uploadRes.body.sha256).toBe(expectedSha);
    expect(s3Stub.objects.has(`sika-kyc/${uploadRes.body.storage_key as string}`)).toBe(true);

    const urlRes = await request(app.getHttpServer())
      .get(`/v1/organizations/${orgId}/kyc-documents/${uploadRes.body.id as string}/url`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    expect(urlRes.body.url).toContain('X-Amz-Expires=300');

    // 7. Submit KYC + Ops approval (merchant cannot self-approve, risk_analyst can)
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/submit-kyc`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);

    // Merchant owner cannot approve their own KYC
    await request(app.getHttpServer())
      .post(`/v1/ops/organizations/${orgId}/kyc-decision`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ decision: 'approved' })
      .expect(403);

    // Risk analyst approves -> org moves to 'live', live ledger accounts created, audit_logs written
    const opsRes = await request(app.getHttpServer())
      .post(`/v1/ops/organizations/${orgId}/kyc-decision`)
      .set('Authorization', `Bearer ${analystToken}`)
      .send({ decision: 'approved', notes: 'Ghana Card verified' })
      .expect(200);
    expect(opsRes.body.organizationStatus).toBe('live');

    const liveAccounts = await pool.query(
      `SELECT purpose FROM sika.ledger_accounts
       WHERE owner_type = 'organization' AND owner_id = $1 AND livemode = true`,
      [orgId],
    );
    expect(liveAccounts.rows.map((r) => r.purpose).sort()).toEqual(['available', 'pending', 'reserve']);

    const auditRow = await pool.query(
      `SELECT action, actor_id FROM sika.audit_logs
       WHERE organization_id = $1 AND action = 'kyc.approved'`,
      [orgId],
    );
    expect(auditRow.rowCount).toBe(1);
    expect(auditRow.rows[0]!.actor_id).toBe(analystId);
  });
});
