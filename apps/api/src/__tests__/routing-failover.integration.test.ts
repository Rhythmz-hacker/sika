import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../app.module.js';
import { ControlTransactionsService } from '../control/control-transactions.service.js';
import { PG_POOL } from '../database/database.module.js';
import { CircuitBreakerService } from '../payments/circuit-breaker.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

describe('Phase A Step 1: Provider Routing, Circuit Breakers & Failover', () => {
  let app: INestApplication;
  let pool: pg.Pool;
  let adminPool: pg.Pool;
  let redis: Redis;
  let paymentsService: PaymentsService;
  let breakerService: CircuitBreakerService;
  let controlTxns: ControlTransactionsService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    await app.init();

    pool = moduleRef.get(PG_POOL);
    adminPool = new pg.Pool({
      connectionString: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
    });
    redis = moduleRef.get(REDIS_CLIENT);
    paymentsService = moduleRef.get(PaymentsService);
    breakerService = moduleRef.get(CircuitBreakerService);
    controlTxns = moduleRef.get(ControlTransactionsService);
  });

  beforeEach(async () => {
    await redis.flushdb();
    await pool.query(
      `UPDATE sika.routing_rules rr
       SET priority = CASE WHEN p.code = 'sandbox_aggregator' THEN 10 ELSE 200 END,
           traffic_percent = CASE WHEN p.code = 'sandbox_aggregator' THEN 100 ELSE 0 END,
           active = true
       FROM sika.providers p
       WHERE rr.provider_id = p.id AND rr.rail = 'mtn_momo' AND rr.livemode = false
         AND p.code IN ('sandbox_aggregator', 'sandbox_secondary')`,
    );
    await pool.query(
      `UPDATE sika.providers SET active = true WHERE code IN ('sandbox_aggregator', 'sandbox_secondary')`,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await adminPool.end();
    await app.close();
  });

  async function setupMerchantWithTestKey(label: string) {
    const email = `${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@sika.gh`;
    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: `Route ${label}`, email, password: 'Password123!' })
      .expect(201);
    const token = reg.body.tokens.accessToken as string;

    const org = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${token}`)
      .send({ type: 'merchant', displayName: `RouteOrg ${label}` })
      .expect(201);
    const orgId = org.body.id as string;

    const key = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${token}`)
      .send({ livemode: false })
      .expect(201);

    return { token, orgId, skTest: key.body.secretKey as string };
  }

  it('splits traffic by traffic_percent among healthy same-priority rules and records routing_decision', async () => {
    const { skTest } = await setupMerchantWithTestKey('weighted');

    await pool.query(
      `UPDATE sika.routing_rules rr
       SET priority = 10, traffic_percent = 50, active = true
       FROM sika.providers p
       WHERE rr.provider_id = p.id AND rr.rail = 'mtn_momo' AND rr.livemode = false
         AND p.code IN ('sandbox_aggregator', 'sandbox_secondary')`,
    );

    const chosenProviders = new Set<string>();
    let lastPaymentId = '';
    for (let i = 0; i < 16; i += 1) {
      const res = await request(app.getHttpServer())
        .post('/v1/payments')
        .set('Authorization', `Bearer ${skTest}`)
        .set('Idempotency-Key', `weight-${Date.now()}-${i}`)
        .send({
          amountMinor: 5000,
          rail: 'mtn_momo',
          payerPhone: '0241234567',
        })
        .expect(201);
      lastPaymentId = res.body.id as string;
      const decision = res.body.routingDecision as { providerCode: string; reason: string };
      expect(decision).toBeTruthy();
      expect(decision.reason).toBe('weighted_split_50pct');
      chosenProviders.add(decision.providerCode);
    }

    expect(chosenProviders.has('sandbox_aggregator')).toBe(true);
    expect(chosenProviders.has('sandbox_secondary')).toBe(true);

    // Control timeline exposes routingDecision
    const detail = await controlTxns.getPaymentTimeline(lastPaymentId);
    expect(detail.routingDecision).toBeTruthy();
    expect((detail.routingDecision as { providerCode: string }).providerCode).toBeTruthy();
  });

  it('opens per-method circuit breaker after N failures, routes around it while other rails stay closed, and recovers via half_open', async () => {
    const { skTest } = await setupMerchantWithTestKey('breaker');
    const provRes = await pool.query<{ id: string }>(
      `SELECT id FROM sika.providers WHERE code = 'sandbox_aggregator'`,
    );
    const sandboxId = provRes.rows[0]!.id;

    // Record failureThreshold failures on mtn_momo only
    for (let i = 0; i < breakerService.failureThreshold; i += 1) {
      await breakerService.recordFailure(sandboxId, 'sandbox_aggregator', 'mtn_momo', `Simulated timeout #${i + 1}`);
    }

    const mtnSnap = await breakerService.getSnapshot(sandboxId, 'sandbox_aggregator', 'mtn_momo');
    expect(mtnSnap.state).toBe('open');

    // telecel_cash on the same provider must remain closed
    const telecelSnap = await breakerService.getSnapshot(sandboxId, 'sandbox_aggregator', 'telecel_cash');
    expect(telecelSnap.state).toBe('closed');

    // DB breaker event + incident created
    const evRes = await pool.query(
      `SELECT from_state, to_state FROM sika.provider_breaker_events
       WHERE provider_id = $1 AND rail = 'mtn_momo' AND from_state = 'closed' AND to_state = 'open'
       ORDER BY created_at DESC LIMIT 1`,
      [sandboxId],
    );
    expect(evRes.rowCount).toBe(1);

    const incRes = await pool.query(
      `SELECT id FROM sika.provider_incidents
       WHERE provider_id = $1 AND resolved_at IS NULL AND title LIKE '%[mtn_momo]%'`,
      [sandboxId],
    );
    expect(incRes.rowCount).toBeGreaterThan(0);

    // Next mtn_momo payment skips sandbox_aggregator and routes to sandbox_secondary
    const pay = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', `brk-fallback-${Date.now()}`)
      .send({
        amountMinor: 10000,
        rail: 'mtn_momo',
        payerPhone: '0241234567',
      })
      .expect(201);
    expect(pay.body.routingDecision.providerCode).toBe('sandbox_secondary');
    expect(pay.body.routingDecision.reason).toBe('primary_breaker_open_or_restricted');

    // Simulate cooldown elapsed -> half_open -> recordSuccess -> closed
    const expiredSnap = {
      state: 'open',
      failureCount: breakerService.failureThreshold,
      openedAt: Date.now() - 120_000,
      cooldownUntil: Date.now() - 1000,
    };
    await redis.set(`sika:breaker:${sandboxId}:mtn_momo`, JSON.stringify(expiredSnap));
    const halfOpenGate = await breakerService.canAttempt(sandboxId, 'sandbox_aggregator', 'mtn_momo');
    expect(halfOpenGate.allowed).toBe(true);
    expect(halfOpenGate.state).toBe('half_open');

    await breakerService.recordSuccess(sandboxId, 'sandbox_aggregator', 'mtn_momo');
    const closedSnap = await breakerService.getSnapshot(sandboxId, 'sandbox_aggregator', 'mtn_momo');
    expect(closedSnap.state).toBe('closed');
  });

  it('fails over to secondary provider ONLY when primary confirms failure, using an attempt-scoped reference', async () => {
    const { skTest } = await setupMerchantWithTestKey('failover-ok');

    const primaryAdapter = (paymentsService as unknown as {
      getAdapter: (cls: string) => { initiateCollection: (...a: unknown[]) => unknown };
    }).getAdapter('SandboxAggregatorAdapter');
    const secondaryAdapter = (paymentsService as unknown as {
      getAdapter: (cls: string) => { initiateCollection: (inp: { paymentReference: string }) => unknown };
    }).getAdapter('SecondarySandboxAdapter');

    vi.spyOn(primaryAdapter, 'initiateCollection').mockResolvedValueOnce({
      providerReference: `SBX-CONFIRMED-FAIL-${Date.now()}`,
      status: 'failed',
      providerStatusCode: 'PROVIDER_ERROR',
      providerMessage: 'Primary confirmed provider failure',
      latencyMs: 12,
      costMinor: 0n,
    });
    const secSpy = vi.spyOn(secondaryAdapter, 'initiateCollection');

    const res = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', `fo-confirmed-${Date.now()}`)
      .send({
        amountMinor: 12000,
        rail: 'mtn_momo',
        payerPhone: '0241234567',
      });
    expect(res.status, res.text).toBe(201);

    expect(res.body.status).toBe('pending');
    expect(res.body.routingDecision.providerCode).toBe('sandbox_secondary');
    expect(res.body.routingDecision.fallbackUsed).toBe(true);

    // Secondary received attempt-scoped reference (-a2), never primary's bare reference
    expect(secSpy).toHaveBeenCalledTimes(1);
    const secRef = secSpy.mock.calls[0]![0].paymentReference;
    expect(secRef).toBe(`${res.body.reference}-a2`);

    const attempts = await pool.query(
      `SELECT attempt_number, status FROM sika.payment_attempts WHERE payment_id = $1 ORDER BY attempt_number ASC`,
      [res.body.id],
    );
    expect(attempts.rows).toEqual([
      { attempt_number: 1, status: 'failed' },
      { attempt_number: 2, status: 'pending' },
    ]);
  });

  it('does NOT fail over or double-charge when primary times out and queryTransaction is unknown/unreachable', async () => {
    const { skTest } = await setupMerchantWithTestKey('failover-block');

    const primaryAdapter = (paymentsService as unknown as {
      getAdapter: (cls: string) => {
        initiateCollection: (...a: unknown[]) => unknown;
        queryTransaction: (...a: unknown[]) => unknown;
      };
    }).getAdapter('SandboxAggregatorAdapter');
    const secondaryAdapter = (paymentsService as unknown as {
      getAdapter: (cls: string) => { initiateCollection: (...a: unknown[]) => unknown };
    }).getAdapter('SecondarySandboxAdapter');

    vi.spyOn(primaryAdapter, 'initiateCollection').mockRejectedValueOnce(new Error('ETIMEDOUT'));
    vi.spyOn(primaryAdapter, 'queryTransaction').mockRejectedValueOnce(new Error('ETIMEDOUT'));
    const secSpy = vi.spyOn(secondaryAdapter, 'initiateCollection');

    const res = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${skTest}`)
      .set('Idempotency-Key', `fo-timeout-${Date.now()}`)
      .send({
        amountMinor: 15000,
        rail: 'mtn_momo',
        payerPhone: '0241234567',
      })
      .expect(201);

    // Must stay pending on primary for sweeper, never reach secondary
    expect(res.body.status).toBe('pending');
    expect(res.body.routingDecision.providerCode).toBe('sandbox_aggregator');
    expect(res.body.routingDecision.uncertainStayWithFirst).toBe(true);
    expect(secSpy).not.toHaveBeenCalled();

    const attempts = await pool.query(
      `SELECT attempt_number, status FROM sika.payment_attempts WHERE payment_id = $1 ORDER BY attempt_number ASC`,
      [res.body.id],
    );
    expect(attempts.rows).toEqual([{ attempt_number: 1, status: 'pending' }]);
  });

  it('keeps PaystackAdapter restricted to test mode (livemode=false) even if a live routing rule exists', async () => {
    const email = `live-ps-${Date.now()}@sika.gh`;
    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Live PS', email, password: 'Password123!' })
      .expect(201);
    const token = reg.body.tokens.accessToken as string;

    const org = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${token}`)
      .send({ type: 'merchant', displayName: 'LivePS Org' })
      .expect(201);
    const orgId = org.body.id as string;

    await pool.query(`UPDATE sika.organizations SET status = 'live' WHERE id = $1`, [orgId]);
    const keyRes = await request(app.getHttpServer())
      .post(`/v1/organizations/${orgId}/api-keys`)
      .set('Authorization', `Bearer ${token}`)
      .send({ livemode: true })
      .expect(201);
    const skLive = keyRes.body.secretKey as string;

    const psProv = await pool.query<{ id: string }>(`SELECT id FROM sika.providers WHERE code = 'paystack'`);
    const psId = psProv.rows[0]!.id;

    // Insert temporary live paystack rule using adminPool, and clean up afterwards
    const prevRules = await adminPool.query<{ id: string; active: boolean }>(
      `SELECT id, active FROM sika.routing_rules WHERE rail = 'mtn_momo' AND livemode = true`,
    );
    await adminPool.query(`UPDATE sika.routing_rules SET active = false WHERE rail = 'mtn_momo' AND livemode = true`);
    const ruleIns = await adminPool.query<{ id: string }>(
      `INSERT INTO sika.routing_rules (rail, livemode, provider_id, priority, traffic_percent, active)
       VALUES ('mtn_momo', true, $1, 1, 100, true)
       RETURNING id`,
      [psId],
    );

    try {
      await request(app.getHttpServer())
        .post('/v1/payments')
        .set('Authorization', `Bearer ${skLive}`)
        .set('Idempotency-Key', `live-ps-${Date.now()}`)
        .send({
          amountMinor: 5000,
          rail: 'mtn_momo',
          payerPhone: '0241234567',
        })
        .expect(422);
    } finally {
      await adminPool.query(`DELETE FROM sika.routing_rules WHERE id = $1`, [ruleIns.rows[0]!.id]);
      for (const r of prevRules.rows) {
        await adminPool.query(`UPDATE sika.routing_rules SET active = $2 WHERE id = $1`, [r.id, r.active]);
      }
    }
  });
});
