import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash } from 'node:crypto';
import type pg from 'pg';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { PG_POOL } from '../database/database.module.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

describe('DeveloperModule (Phase 4 integration)', () => {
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

  async function createMerchantOrg(label: string, makeLive = false) {
    const email = `${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@sika.gh`;
    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: `Dev ${label}`, email, password: 'Password123!' })
      .expect(201);
    const token = reg.body.tokens.accessToken as string;
    const userId = reg.body.user.id as string;

    const org = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${token}`)
      .send({ type: 'merchant', displayName: `Org ${label}` })
      .expect(201);
    const orgId = org.body.id as string;

    if (makeLive) {
      await pool.query(`UPDATE sika.organizations SET status = 'live' WHERE id = $1`, [orgId]);
    }

    return { token, userId, orgId };
  }

  it('creates test API key (secret shown once, stored as sha256), lists masked, and revokes', async () => {
    const { token, orgId } = await createMerchantOrg('keys-crud');

    const createRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Test Key', livemode: false })
      .expect(201);

    expect(createRes.body.publicKey).toMatch(/^pk_test_/);
    expect(createRes.body.secretKey).toMatch(/^sk_test_/);

    const secretKey = createRes.body.secretKey as string;
    const keyId = createRes.body.id as string;
    const expectedHash = createHash('sha256').update(secretKey).digest('hex');

    const dbRow = await pool.query('SELECT secret_hash FROM sika.api_keys WHERE id = $1', [keyId]);
    expect(dbRow.rows[0]!.secret_hash).toBe(expectedHash);

    // List only exposes masked prefix, never secretKey or secretHash
    const listRes = await request(app.getHttpServer())
      .get(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(listRes.body).toHaveLength(1);
    expect(listRes.body[0]!.secretKey).toBeUndefined();
    expect(listRes.body[0]!.secretHash).toBeUndefined();
    expect(listRes.body[0]!.secretMasked).toBe(`${secretKey.slice(0, 12)}...`);

    // Key works before revocation
    await request(app.getHttpServer())
      .get('/v1/gateway/balances')
      .set('Authorization', `Bearer ${secretKey}`)
      .expect(200);

    // Revoke
    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys/${keyId}/revoke`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    // Revoked key is rejected
    await request(app.getHttpServer())
      .get('/v1/gateway/balances')
      .set('Authorization', `Bearer ${secretKey}`)
      .expect(401);
  });

  it('blocks live API key creation until organization status is live', async () => {
    const { token, orgId } = await createMerchantOrg('live-gate', false);

    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Live Key', livemode: true })
      .expect(403);

    await pool.query(`UPDATE sika.organizations SET status = 'live' WHERE id = $1`, [orgId]);

    const liveRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Live Key', livemode: true })
      .expect(201);

    expect(liveRes.body.publicKey).toMatch(/^pk_live_/);
    expect(liveRes.body.secretKey).toMatch(/^sk_live_/);
  });

  it('strictly isolates test keys from live data (and vice versa)', async () => {
    const { token, orgId } = await createMerchantOrg('livemode-iso', true);

    const testKeyRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${token}`)
      .send({ livemode: false })
      .expect(201);
    const skTest = testKeyRes.body.secretKey as string;

    const liveKeyRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${token}`)
      .send({ livemode: true })
      .expect(201);
    const skLive = liveKeyRes.body.secretKey as string;

    // Write customer in live mode
    await request(app.getHttpServer())
      .post('/v1/gateway/customers')
      .set('Authorization', `Bearer ${skLive}`)
      .set('Idempotency-Key', 'iso-live-1')
      .send({ name: 'Live Customer Only' })
      .expect(201);

    // Write customer in test mode
    await request(app.getHttpServer())
      .post('/v1/gateway/customers')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', 'iso-test-1')
      .send({ name: 'Test Customer Only' })
      .expect(201);

    // Test key only sees test customer, never live customer
    const testList = await request(app.getHttpServer())
      .get('/v1/gateway/customers')
      .set('Authorization', `Bearer ${skTest}`)
      .expect(200);
    expect(testList.body.livemode).toBe(false);
    expect(testList.body.customers.map((c: { name: string }) => c.name)).toEqual([
      'Test Customer Only',
    ]);

    // Live key only sees live customer, never test customer
    const liveList = await request(app.getHttpServer())
      .get('/v1/gateway/customers')
      .set('Authorization', `Bearer ${skLive}`)
      .expect(200);
    expect(liveList.body.livemode).toBe(true);
    expect(liveList.body.customers.map((c: { name: string }) => c.name)).toEqual([
      'Live Customer Only',
    ]);
  });

  it('replays stored response for same Idempotency-Key + same body and requires Idempotency-Key', async () => {
    const { token, orgId } = await createMerchantOrg('idem-replay');
    const keyRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${token}`)
      .send({ livemode: false })
      .expect(201);
    const sk = keyRes.body.secretKey as string;

    // Missing Idempotency-Key -> 400
    await request(app.getHttpServer())
      .post('/v1/gateway/customers')
      .set('Authorization', `Bearer ${sk}`)
      .send({ name: 'No Key' })
      .expect(400);

    const first = await request(app.getHttpServer())
      .post('/v1/gateway/customers')
      .set('Authorization', `Bearer ${sk}`)
      .set('Idempotency-Key', 'idem-same-1')
      .send({ name: 'Kofi', email: 'kofi@sika.gh' })
      .expect(201);

    const second = await request(app.getHttpServer())
      .post('/v1/gateway/customers')
      .set('Authorization', `Bearer ${sk}`)
      .set('Idempotency-Key', 'idem-same-1')
      .send({ name: 'Kofi', email: 'kofi@sika.gh' })
      .expect(201);

    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.requestNonce).toBe(first.body.requestNonce);
    expect(second.body.customer.id).toBe(first.body.customer.id);
  });

  it('returns 422 when same Idempotency-Key is reused with a different body', async () => {
    const { token, orgId } = await createMerchantOrg('idem-mismatch');
    const keyRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${token}`)
      .send({ livemode: false })
      .expect(201);
    const sk = keyRes.body.secretKey as string;

    await request(app.getHttpServer())
      .post('/v1/gateway/customers')
      .set('Authorization', `Bearer ${sk}`)
      .set('Idempotency-Key', 'idem-diff-1')
      .send({ name: 'Body A' })
      .expect(201);

    await request(app.getHttpServer())
      .post('/v1/gateway/customers')
      .set('Authorization', `Bearer ${sk}`)
      .set('Idempotency-Key', 'idem-diff-1')
      .send({ name: 'Body B' })
      .expect(422);
  });

  it('returns 409 when same Idempotency-Key is sent while first request is still in flight', async () => {
    const { token, orgId } = await createMerchantOrg('idem-inflight');
    const keyRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${token}`)
      .send({ livemode: false })
      .expect(201);
    const sk = keyRes.body.secretKey as string;

    const p1 = request(app.getHttpServer())
      .post('/v1/gateway/customers')
      .set('Authorization', `Bearer ${sk}`)
      .set('Idempotency-Key', 'idem-race-1')
      .send({ name: '__slow__' });

    // Brief delay so p1 acquires the in-flight lock first
    await new Promise((r) => setTimeout(r, 40));

    const p2 = request(app.getHttpServer())
      .post('/v1/gateway/customers')
      .set('Authorization', `Bearer ${sk}`)
      .set('Idempotency-Key', 'idem-race-1')
      .send({ name: '__slow__' });

    const [r1, r2] = await Promise.all([p1, p2]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);
  });

  it('allows reusing Idempotency-Key after 24h expiration', async () => {
    const { token, orgId } = await createMerchantOrg('idem-expire');
    const keyRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${token}`)
      .send({ livemode: false })
      .expect(201);
    const sk = keyRes.body.secretKey as string;

    const first = await request(app.getHttpServer())
      .post('/v1/gateway/customers')
      .set('Authorization', `Bearer ${sk}`)
      .set('Idempotency-Key', 'idem-exp-1')
      .send({ name: 'First Run' })
      .expect(201);

    // Simulate >24h passage
    await pool.query(
      `UPDATE sika.idempotency_keys SET expires_at = now() - interval '1 minute'
       WHERE organization_id = $1 AND key = 'idem-exp-1'`,
      [orgId],
    );

    const second = await request(app.getHttpServer())
      .post('/v1/gateway/customers')
      .set('Authorization', `Bearer ${sk}`)
      .set('Idempotency-Key', 'idem-exp-1')
      .send({ name: 'First Run' })
      .expect(201);

    expect(second.body.requestNonce).not.toBe(first.body.requestNonce);
    expect(second.body.customer.id).not.toBe(first.body.customer.id);
  });

  it('rate-limits per API key at 100 req/s and returns 429 with Retry-After', async () => {
    const { token, orgId } = await createMerchantOrg('ratelimit-key');
    const keyRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${token}`)
      .send({ livemode: false })
      .expect(201);
    const sk = keyRes.body.secretKey as string;
    const keyId = keyRes.body.id as string;

    // Pre-seed counter to 100 in current second to avoid 100 sequential HTTP calls in test
    const epochSec = Math.floor(Date.now() / 1000);
    await redis.set(`ratelimit:apikey:${keyId}:${epochSec}`, '100', 'EX', 5);

    const limitedRes = await request(app.getHttpServer())
      .get('/v1/gateway/balances')
      .set('Authorization', `Bearer ${sk}`)
      .expect(429);

    expect(limitedRes.headers['retry-after']).toBe('1');
  });

  it('sets Request-Id on every response and writes sanitized api_request_logs', async () => {
    const { token, orgId } = await createMerchantOrg('req-logs');
    const keyRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${token}`)
      .send({ livemode: false })
      .expect(201);
    const sk = keyRes.body.secretKey as string;

    const res = await request(app.getHttpServer())
      .get('/v1/gateway/balances')
      .set('Authorization', `Bearer ${sk}`)
      .expect(200);

    const requestId = res.headers['request-id'];
    expect(requestId).toBeTruthy();

    // Allow async finish-handler insert to complete
    await new Promise((r) => setTimeout(r, 50));

    const logRes = await pool.query(
      `SELECT organization_id, method, path, status_code, duration_ms, request_id
       FROM sika.api_request_logs
       WHERE request_id = $1`,
      [requestId],
    );
    expect(logRes.rowCount).toBe(1);
    expect(logRes.rows[0]!.organization_id).toBe(orgId);
    expect(logRes.rows[0]!.method).toBe('GET');
    expect(logRes.rows[0]!.path).toBe('/v1/gateway/balances');
    expect(logRes.rows[0]!.status_code).toBe(200);
    expect(logRes.rows[0]!.duration_ms).toBeGreaterThanOrEqual(0);
  });

  it('creates webhook endpoints (https only, SSRF-protected) and allows resending events', async () => {
    const { token, orgId } = await createMerchantOrg('webhooks-api');

    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/webhook-endpoints`)
      .set('Authorization', `Bearer ${token}`)
      .send({ url: 'http://93.184.216.34/hook', livemode: false })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/webhook-endpoints`)
      .set('Authorization', `Bearer ${token}`)
      .send({ url: 'https://127.0.0.1/hook', livemode: false })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/webhook-endpoints`)
      .set('Authorization', `Bearer ${token}`)
      .send({ url: 'https://169.254.169.254/latest', livemode: false })
      .expect(400);

    const ep = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/webhook-endpoints`)
      .set('Authorization', `Bearer ${token}`)
      .send({ url: 'https://93.184.216.34/sika-hook', livemode: false })
      .expect(201);
    expect(ep.body.signingSecret).toMatch(/^whsec_/);

    const list = await request(app.getHttpServer())
      .get(`/v1/organizations/${orgId}/webhook-endpoints`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]!.signingSecret).toBeUndefined();

    const ev = await pool.query(
      `INSERT INTO sika.events (organization_id, livemode, type, entity_type, entity_id, payload)
       VALUES ($1, false, 'payment.succeeded', 'payment', gen_random_uuid(), '{}'::jsonb)
       RETURNING id`,
      [orgId],
    );
    const eventId = ev.rows[0]!.id as string;

    const resend = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/events/${eventId}/resend`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(resend.body.queued).toBe(true);
  });
});
