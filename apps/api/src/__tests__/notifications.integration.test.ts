import 'reflect-metadata';
import { createHmac } from 'node:crypto';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type pg from 'pg';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withTransaction } from '@sika/ledger';
import { AppModule } from '../app.module.js';
import { PG_POOL } from '../database/database.module.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

describe('Email notifications & safety (integration)', () => {
  let app: INestApplication;
  let pool: pg.Pool;
  let redis: Redis;
  let notifications: NotificationsService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    await app.init();
    pool = moduleRef.get(PG_POOL);
    redis = moduleRef.get(REDIS_CLIENT);
    notifications = moduleRef.get(NotificationsService);
  });

  beforeEach(async () => {
    const keys = await redis.keys('sika:sec_email_rl:*');
    if (keys.length > 0) await redis.del(...keys);
  });

  afterAll(async () => {
    await app.close();
  });

  it('writes outbox row in the same transaction and rolls back cleanly on error', async () => {
    const eventId = `tx-rollback-${Date.now()}`;
    const email = `rollback-${Date.now()}@sika.gh`;

    await expect(
      withTransaction(pool, async (client) => {
        await notifications.enqueueEmail(client, {
          to: email,
          template: 'merchant_welcome',
          data: {
            businessName: 'Rollback Shop',
            dashboardUrl: 'https://sika.munpesa.com/dashboard',
          },
          eventId,
        });
        throw new Error('simulated business failure');
      }),
    ).rejects.toThrow('simulated business failure');

    const res = await pool.query(
      `SELECT 1 FROM sika.notifications WHERE event_id = $1`,
      [eventId],
    );
    expect(res.rowCount).toBe(0);
  });

  it('deduplicates repeated outbox inserts for the same (eventId, template, recipient)', async () => {
    const eventId = `dedup-${Date.now()}`;
    const email = `dedup-${Date.now()}@sika.gh`;

    const first = await notifications.enqueueEmail(pool, {
      to: email,
      template: 'payout_sent',
      data: {
        businessName: 'Dedup Shop',
        reference: 'PO-DEDUP-1',
        amountMinor: 50000,
        accountLast4: '3456',
        payoutsUrl: 'https://sika.munpesa.com/dashboard/payouts',
      },
      eventId,
    });
    const second = await notifications.enqueueEmail(pool, {
      to: email,
      template: 'payout_sent',
      data: {
        businessName: 'Dedup Shop',
        reference: 'PO-DEDUP-1',
        amountMinor: 50000,
        accountLast4: '3456',
        payoutsUrl: 'https://sika.munpesa.com/dashboard/payouts',
      },
      eventId,
    });

    expect(first.skipped).toBe(false);
    expect(second.skipped).toBe(true);
    expect(second.reason).toBe('duplicate_idempotency');
  });

  it('refuses expired and reused verify-email action tokens', async () => {
    const ts = Date.now();
    const regRes = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: 'Verify User',
        email: `verify-${ts}@sika.gh`,
        password: 'Password123!',
      })
      .expect(201);

    const userId = regRes.body.user.id as string;

    // Extract the verify token created during register from email_action_tokens?
    // Since token is stored hashed, test creating a token directly via service:
    const validToken = await notifications.createActionToken(pool, {
      userId,
      purpose: 'verify_email',
      ttlSeconds: 3600,
    });

    await request(app.getHttpServer())
      .get(`/v1/notifications/verify-email?token=${validToken}`)
      .expect(200);

    // Reused token refused
    const reuseRes = await request(app.getHttpServer())
      .get(`/v1/notifications/verify-email?token=${validToken}`)
      .expect(400);
    expect(reuseRes.body.message).toMatch(/already been used/i);

    // Expired token refused
    const expiredToken = await notifications.createActionToken(pool, {
      userId,
      purpose: 'verify_email',
      ttlSeconds: -60,
    });
    const expRes = await request(app.getHttpServer())
      .get(`/v1/notifications/verify-email?token=${expiredToken}`)
      .expect(400);
    expect(expRes.body.message).toMatch(/expired/i);
  });

  it('enforces per-recipient hourly rate limit (max 5) on security emails', async () => {
    const email = `ratelimit-${Date.now()}@sika.gh`;
    for (let i = 0; i < 5; i += 1) {
      await notifications.enqueueEmail(pool, {
        to: email,
        template: 'password_changed',
        data: {
          fullName: 'Rate Limit User',
          changedAt: new Date().toUTCString(),
          securityUrl: 'https://sika.munpesa.com/dashboard/settings/security',
        },
        eventId: `rl-${Date.now()}-${i}`,
      });
    }

    await expect(
      notifications.enqueueEmail(pool, {
        to: email,
        template: 'password_changed',
        data: {
          fullName: 'Rate Limit User',
          changedAt: new Date().toUTCString(),
          securityUrl: 'https://sika.munpesa.com/dashboard/settings/security',
        },
        eventId: `rl-${Date.now()}-6`,
      }),
    ).rejects.toThrow(/Too many security emails/);
  });

  it('verifies bounce webhook signature, records bounce, and rejects bad signatures', async () => {
    const email = `bounced-${Date.now()}@sika.gh`;
    const payload = JSON.stringify({
      email,
      reason: '550 5.1.1 User unknown',
      provider: 'resend',
      eventId: `evt-${Date.now()}`,
    });

    await request(app.getHttpServer())
      .post('/v1/notifications/webhooks/bounce')
      .set('Content-Type', 'application/json')
      .set('x-email-signature', 'bad-sig')
      .send(payload)
      .expect(401);

    const secret = process.env.EMAIL_WEBHOOK_SECRET ?? 'sika-dev-email-webhook-secret';
    const sig = createHmac('sha256', secret).update(payload).digest('hex');

    const okRes = await request(app.getHttpServer())
      .post('/v1/notifications/webhooks/bounce')
      .set('Content-Type', 'application/json')
      .set('x-email-signature', sig)
      .send(payload)
      .expect(201);

    expect(okRes.body.recorded).toBe(true);
    const bounceRow = await pool.query(
      `SELECT 1 FROM sika.email_bounces WHERE email = $1`,
      [email],
    );
    expect(bounceRow.rowCount).toBe(1);
  });

  it('returns only { status, version } on public /health and exposes email/worker on staff-only /health/details', async () => {
    const pubRes = await request(app.getHttpServer()).get('/health').expect(200);
    expect(Object.keys(pubRes.body).sort()).toEqual(['status', 'version']);

    await request(app.getHttpServer()).get('/health/details').expect(401);

    // Register a user and check 403 without ops_admin+, then 200 with ops_admin
    const ts = Date.now();
    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Health Staff', email: `hstaff-${ts}@sika.gh`, password: 'Password123!' })
      .expect(201);
    const token = reg.body.tokens.accessToken as string;

    await request(app.getHttpServer())
      .get('/health/details')
      .set('Authorization', `Bearer ${token}`)
      .expect(403);

    await pool.query(
      `UPDATE sika.users SET platform_role = 'ops_admin' WHERE id = $1`,
      [reg.body.user.id],
    );
    await redis.set('sika:worker:heartbeat', String(Date.now()), 'EX', 90);

    const detRes = await request(app.getHttpServer())
      .get('/health/details')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(detRes.body.db).toBe('up');
    expect(detRes.body.redis).toBe('up');
    expect(detRes.body.migrations).toBe('up');
    expect(detRes.body.email).toBeDefined();
    expect(typeof detRes.body.email.provider).toBe('string');
    expect(typeof detRes.body.email.configured).toBe('boolean');
    expect(detRes.body.worker.status).toBe('up');
    expect(typeof detRes.body.worker.heartbeatAgeSeconds).toBe('number');
  });
});
