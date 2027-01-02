import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, LedgerService, withTransaction } from '@sika/ledger';
import { encryptField, verifyHmacSha256 } from '@sika/shared';
import {
  DAILY_KYC_EXPIRY_SCHEDULE,
  DAILY_POOL_CHECK_SCHEDULE,
  WorkerService,
  type WebhookTransport,
} from '../worker.service.js';

const APP_DB_URL =
  process.env.DATABASE_URL ?? 'postgresql://sika_app:sika_app_dev_password@localhost:5432/sika';
const MIGRATION_DB_URL =
  process.env.MIGRATION_DATABASE_URL ?? 'postgresql://sika:sika_dev_password@localhost:5432/sika';
const ENC_KEY =
  process.env.ENCRYPTION_KEY_HEX ??
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function startWebhookReceiver() {
  const received: Array<{ headers: Record<string, string | string[] | undefined>; body: string }> = [];
  let nextStatus = 200;

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      received.push({
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      res.statusCode = nextStatus;
      res.end('ok');
    });
  });

  return new Promise<{
    server: Server;
    url: string;
    received: typeof received;
    setNextStatus: (s: number) => void;
  }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}/webhook`,
        received,
        setNextStatus: (s: number) => {
          nextStatus = s;
        },
      });
    });
  });
}

describe('WorkerService (Phase 6 integration)', () => {
  let appPool: pg.Pool;
  let migrationPool: pg.Pool;
  let worker: WorkerService;
  let receiver: Awaited<ReturnType<typeof startWebhookReceiver>>;

  beforeAll(async () => {
    appPool = createPool(APP_DB_URL);
    migrationPool = new pg.Pool({ connectionString: MIGRATION_DB_URL });
    receiver = await startWebhookReceiver();
    const testTransport: WebhookTransport = async (_target, body, signatureHeader) => {
      const resp = await fetch(receiver.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Sika-Signature': signatureHeader,
        },
        body,
      });
      return { status: resp.status, ok: resp.ok };
    };
    worker = new WorkerService(appPool, migrationPool, ENC_KEY, testTransport);
  });

  afterAll(async () => {
    receiver.server.close();
    await appPool.end();
    await migrationPool.end();
  });

  it('sweeps stuck valid provider_callbacks older than 30s and is safe to run twice', async () => {
    const orgId = randomUUID();
    const paymentId = randomUUID();
    const provRef = `SBX-SWEEP-${Date.now()}`;

    await appPool.query(
      `INSERT INTO sika.organizations (id, public_id, type, display_name)
       VALUES ($1, $2, 'merchant', 'Sweep Org')`,
      [orgId, `MID-${Math.floor(100000 + Math.random() * 899999)}`],
    );
    const provRes = await appPool.query(
      `SELECT id FROM sika.providers WHERE code = 'sandbox_aggregator'`,
    );
    const providerId = provRes.rows[0]!.id as string;

    await appPool.query(
      `INSERT INTO sika.payments (id, reference, organization_id, livemode, amount_minor, fee_minor, currency, rail, channel, status)
       VALUES ($1, $2, $3, false, 5000, 100, 'GHS', 'mtn_momo', 'api', 'pending')`,
      [paymentId, `SK-SWP-${Math.floor(1000 + Math.random() * 8999)}`, orgId],
    );
    await appPool.query(
      `INSERT INTO sika.payment_attempts (payment_id, attempt_number, provider_id, provider_reference, status)
       VALUES ($1, 1, $2, $3, 'pending')`,
      [paymentId, providerId, provRef],
    );
    await appPool.query(
      `INSERT INTO sika.provider_callbacks (provider_id, provider_reference, signature_valid, body, received_at)
       VALUES ($1, $2, true, $3::jsonb, now() - interval '60 seconds')`,
      [providerId, provRef, JSON.stringify({ providerReference: provRef, status: 'succeeded', amountMinor: 5000 })],
    );

    const count1 = await worker.sweepStuckCallbacks();
    expect(count1).toBeGreaterThanOrEqual(1);

    // Safe to run twice (no double post)
    const count2 = await worker.sweepStuckCallbacks();
    expect(count2).toBe(0);

    const pay = await appPool.query(`SELECT status FROM sika.payments WHERE id = $1`, [paymentId]);
    expect(pay.rows[0]!.status).toBe('succeeded');

    const bal = await appPool.query(
      `SELECT balance_minor FROM sika.account_available_balances
       WHERE owner_type = 'organization' AND owner_id = $1 AND purpose = 'pending' AND livemode = false`,
      [orgId],
    );
    expect(bal.rows[0]!.balance_minor).toBe('4900');
  });

  it('expires timed-out payments and is safe to run twice', async () => {
    const orgId = randomUUID();
    const paymentId = randomUUID();

    await appPool.query(
      `INSERT INTO sika.organizations (id, public_id, type, display_name)
       VALUES ($1, $2, 'merchant', 'Expiry Org')`,
      [orgId, `MID-${Math.floor(100000 + Math.random() * 899999)}`],
    );
    await appPool.query(
      `INSERT INTO sika.payments (id, reference, organization_id, livemode, amount_minor, currency, rail, channel, status, expires_at)
       VALUES ($1, $2, $3, false, 3000, 'GHS', 'mtn_momo', 'api', 'pending', now() - interval '2 minutes')`,
      [paymentId, `SK-EXP-${Math.floor(1000 + Math.random() * 8999)}`, orgId],
    );

    const exp1 = await worker.expireTimedOutPayments();
    expect(exp1).toBeGreaterThanOrEqual(1);

    const exp2 = await worker.expireTimedOutPayments();
    expect(exp2).toBe(0);

    const pay = await appPool.query(`SELECT status FROM sika.payments WHERE id = $1`, [paymentId]);
    expect(pay.rows[0]!.status).toBe('expired');
  });

  it('expireTimedOutPayments queries provider: succeeded credits merchant, unreachable stays pending', async () => {
    const orgId = randomUUID();
    const provRes = await appPool.query<{ id: string }>(
      `SELECT id FROM sika.providers WHERE code = 'sandbox_aggregator' LIMIT 1`,
    );
    const providerId = provRes.rows[0]!.id;

    await appPool.query(
      `INSERT INTO sika.organizations (id, public_id, type, display_name)
       VALUES ($1, $2, 'merchant', 'Query Expiry Org')`,
      [orgId, `MID-${Math.floor(100000 + Math.random() * 899999)}`],
    );

    const pSuccId = randomUUID();
    const pUnreachId = randomUUID();
    await appPool.query(
      `INSERT INTO sika.payments (id, reference, organization_id, livemode, amount_minor, fee_minor, currency, rail, channel, status, expires_at)
       VALUES
         ($1, $2, $3, false, 10000, 195, 'GHS', 'mtn_momo', 'api', 'pending', now() - interval '2 minutes'),
         ($4, $5, $3, false, 10000, 195, 'GHS', 'mtn_momo', 'api', 'pending', now() - interval '2 minutes')`,
      [
        pSuccId,
        `SK-QEXP-1-${Math.floor(1000 + Math.random() * 8999)}`,
        orgId,
        pUnreachId,
        `SK-QEXP-2-${Math.floor(1000 + Math.random() * 8999)}`,
      ],
    );
    const okRef = `SBX-OK-${Date.now()}`;
    const downRef = `SBX-DOWN-${Date.now()}`;
    await appPool.query(
      `INSERT INTO sika.payment_attempts (payment_id, attempt_number, provider_id, provider_reference, status)
       VALUES ($1, 1, $2, $3, 'pending'), ($4, 1, $2, $5, 'pending')`,
      [pSuccId, providerId, okRef, pUnreachId, downRef],
    );

    const mockAdapter = {
      code: 'sandbox_aggregator',
      queryTransaction: async (ref: string) => {
        if (ref === okRef) return { providerReference: ref, status: 'succeeded' as const };
        throw new Error('ECONNREFUSED provider unreachable');
      },
    } as never;

    await worker.expireTimedOutPayments(mockAdapter);

    const s1 = await appPool.query(`SELECT status FROM sika.payments WHERE id = $1`, [pSuccId]);
    const s2 = await appPool.query(`SELECT status FROM sika.payments WHERE id = $1`, [pUnreachId]);
    expect(s1.rows[0]!.status).toBe('succeeded');
    expect(s2.rows[0]!.status).toBe('pending');

    // Merchant pending account credited (10000 - 195 = 9805)
    const bal = await appPool.query(
      `SELECT b.balance_minor
       FROM sika.ledger_balances b
       JOIN sika.ledger_accounts a ON a.id = b.account_id
       WHERE a.owner_id = $1 AND a.purpose = 'pending' AND a.livemode = false`,
      [orgId],
    );
    expect(bal.rows[0]!.balance_minor).toBe('9805');
  });

  it('delivers signed webhooks (Sika-Signature: t=...,v1=...), retries with backoff, and marks gave_up after 3 days with email alert', async () => {
    const orgId = randomUUID();
    const secret = 'whsec_test_signing_secret_123';
    const ciphertext = encryptField(secret, ENC_KEY);

    await appPool.query(
      `INSERT INTO sika.organizations (id, public_id, type, display_name, support_email)
       VALUES ($1, $2, 'merchant', 'Webhook Org', 'alerts@merchant.gh')`,
      [orgId, `MID-${Math.floor(100000 + Math.random() * 899999)}`],
    );

    const epRes = await appPool.query(
      `INSERT INTO sika.webhook_endpoints (organization_id, livemode, url, signing_secret_ciphertext, event_types)
       VALUES ($1, false, 'https://93.184.216.34/webhook', $2, '{*}')
       RETURNING id`,
      [orgId, ciphertext],
    );
    const endpointId = epRes.rows[0]!.id as string;

    {
      const ev1 = await appPool.query(
        `INSERT INTO sika.events (organization_id, livemode, type, entity_type, entity_id, payload)
         VALUES ($1, false, 'payment.succeeded', 'payment', $2, '{"amountMinor":"1000"}'::jsonb)
         RETURNING id`,
        [orgId, randomUUID()],
      );
      const del1 = await appPool.query(
        `INSERT INTO sika.webhook_deliveries (event_id, endpoint_id, status, next_attempt_at)
         VALUES ($1, $2, 'pending', now())
         RETURNING id`,
        [ev1.rows[0]!.id, endpointId],
      );

      receiver.setNextStatus(200);
      await worker.deliverDueWebhooks();

      const delRow1 = await appPool.query(
        `SELECT status, last_http_status FROM sika.webhook_deliveries WHERE id = $1`,
        [del1.rows[0]!.id],
      );
      expect(delRow1.rows[0]!.status).toBe('delivered');
      expect(delRow1.rows[0]!.last_http_status).toBe(200);

      // Verify Sika-Signature header: t=...,v1=...
      const lastReq = receiver.received[receiver.received.length - 1]!;
      const sigHeader = lastReq.headers['sika-signature'] as string;
      expect(sigHeader).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
      const [, tPart, v1Part] = sigHeader.match(/^t=(\d+),v1=([0-9a-f]{64})$/)!;
      expect(verifyHmacSha256(`${tPart}.${lastReq.body}`, secret, v1Part!)).toBe(true);

      // 2. Test retry backoff -> gave_up after 3 days + email notification
      receiver.setNextStatus(500);
      const ev2 = await appPool.query(
        `INSERT INTO sika.events (organization_id, livemode, type, entity_type, entity_id, payload)
         VALUES ($1, false, 'payment.failed', 'payment', $2, '{"amountMinor":"1000"}'::jsonb)
         RETURNING id`,
        [orgId, randomUUID()],
      );
      const del2 = await appPool.query(
        `INSERT INTO sika.webhook_deliveries (event_id, endpoint_id, status, next_attempt_at)
         VALUES ($1, $2, 'pending', now())
         RETURNING id`,
        [ev2.rows[0]!.id, endpointId],
      );

      await worker.deliverDueWebhooks();
      const afterFail1 = await appPool.query(
        `SELECT status, attempt_count, last_http_status FROM sika.webhook_deliveries WHERE id = $1`,
        [del2.rows[0]!.id],
      );
      expect(afterFail1.rows[0]!.status).toBe('failed');
      expect(afterFail1.rows[0]!.attempt_count).toBe(1);
      expect(afterFail1.rows[0]!.last_http_status).toBe(500);

      // Simulate delivery age > 3 days and next_attempt_at <= now()
      await appPool.query(
        `UPDATE sika.webhook_deliveries
         SET created_at = now() - interval '73 hours', next_attempt_at = now()
         WHERE id = $1`,
        [del2.rows[0]!.id],
      );
      await worker.deliverDueWebhooks();

      const afterGaveUp = await appPool.query(
        `SELECT status FROM sika.webhook_deliveries WHERE id = $1`,
        [del2.rows[0]!.id],
      );
      expect(afterGaveUp.rows[0]!.status).toBe('gave_up');

      const notif = await appPool.query(
        `SELECT destination, template FROM sika.notifications
         WHERE organization_id = $1 AND template = 'webhook_gave_up'`,
        [orgId],
      );
      expect(notif.rowCount).toBe(1);
      expect(notif.rows[0]!.destination).toBe('alerts@merchant.gh');
    }
  });

  it('creates monthly partitions for api_request_logs and audit_logs using MIGRATION_DATABASE_URL idempotently', async () => {
    await migrationPool.query(
      `DROP TABLE IF EXISTS sika.api_request_logs_2030_06, sika.api_request_logs_2030_07, sika.audit_logs_2030_06, sika.audit_logs_2030_07`,
    );
    const futureDate = new Date(Date.UTC(2030, 5, 15)); // June 2030 & July 2030
    const created1 = await worker.ensureMonthlyPartitions(futureDate);
    expect(created1).toContain('api_request_logs_2030_06');
    expect(created1).toContain('audit_logs_2030_06');
    expect(created1).toContain('api_request_logs_2030_07');
    expect(created1).toContain('audit_logs_2030_07');

    // Safe to run twice
    const created2 = await worker.ensureMonthlyPartitions(futureDate);
    expect(created2).toEqual([]);
  });

  it('cleans up expired idempotency_keys and old otp_challenges safely', async () => {
    const orgId = randomUUID();
    await appPool.query(
      `INSERT INTO sika.organizations (id, public_id, type, display_name)
       VALUES ($1, $2, 'merchant', 'Cleanup Org')`,
      [orgId, `MID-${Math.floor(100000 + Math.random() * 899999)}`],
    );

    await appPool.query(
      `INSERT INTO sika.idempotency_keys
         (organization_id, livemode, key, request_method, request_path, request_hash, expires_at)
       VALUES ($1, false, 'expired-key-1', 'POST', '/v1/payments', 'abc', now() - interval '1 hour')`,
      [orgId],
    );
    await appPool.query(
      `INSERT INTO sika.otp_challenges
         (destination, purpose, channel, code_hash, expires_at)
       VALUES ('+233244000999', 'login', 'sms', 'hash123', now() - interval '2 days')`,
    );

    const res1 = await worker.cleanupExpiredRecords();
    expect(res1.idempotencyKeys).toBeGreaterThanOrEqual(1);
    expect(res1.otpChallenges).toBeGreaterThanOrEqual(1);

    const res2 = await worker.cleanupExpiredRecords();
    expect(res2.idempotencyKeys).toBe(0);
    expect(res2.otpChallenges).toBe(0);
  });

  it('new-merchant hold is configurable (default 1 day) and releases automatically', async () => {
    const orgId = randomUUID();
    await appPool.query(
      `INSERT INTO sika.organizations (id, public_id, type, display_name)
       VALUES ($1, $2, 'merchant', 'Hold Release Org')`,
      [orgId, `MID-${Math.floor(100000 + Math.random() * 899999)}`],
    );

    const ledger = new LedgerService();
    const { pendingId, availableId } = await withTransaction(appPool, async (client) => {
      const p = await ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: orgId,
        purpose: 'pending',
        currency: 'GHS',
        livemode: true,
        normalBalance: 'credit',
        allowNegative: false,
        name: 'Hold Org pending',
      });
      const a = await ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: orgId,
        purpose: 'available',
        currency: 'GHS',
        livemode: true,
        normalBalance: 'credit',
        allowNegative: false,
        name: 'Hold Org available',
      });
      const clr = await ledger.ensureAccount(client, {
        ownerType: 'provider',
        ownerId: null,
        purpose: 'provider_clearing',
        currency: 'GHS',
        livemode: true,
        normalBalance: 'debit',
        allowNegative: true,
        name: 'Hold Org clearing',
      });
      await ledger.postJournal(client, {
        type: 'payment_capture',
        description: 'Seed pending for auto-release',
        currency: 'GHS',
        livemode: true,
        sourceType: 'payment',
        sourceId: randomUUID(),
        idempotencyKey: `seed-hold:${orgId}`,
        lines: [
          { accountId: clr.id, direction: 'debit', amountMinor: 8500n },
          { accountId: p.id, direction: 'credit', amountMinor: 8500n },
        ],
      });
      return { pendingId: p.id, availableId: a.id };
    });

    const batchRes = await appPool.query(
      `INSERT INTO sika.settlement_batches
         (organization_id, currency, period_start, period_end, gross_minor, fees_minor, net_minor, status, hold_reason, created_at)
       VALUES ($1, 'GHS', now() - interval '2 days', now() - interval '1 day', 8500, 0, 8500, 'held', 'New merchant 1-day reserve hold', now() - interval '25 hours')
       RETURNING id`,
      [orgId],
    );
    const batchId = batchRes.rows[0]!.id as string;

    const releasedCount = await worker.releaseExpiredSettlementHolds();
    expect(releasedCount).toBeGreaterThanOrEqual(1);

    const bAfter = await appPool.query(
      `SELECT status, hold_reason FROM sika.settlement_batches WHERE id = $1`,
      [batchId],
    );
    expect(bAfter.rows[0]!.status).toBe('paid');
    expect(bAfter.rows[0]!.hold_reason).toBeNull();

    const availBal = await appPool.query(
      `SELECT balance_minor FROM sika.ledger_balances WHERE account_id = $1`,
      [availableId],
    );
    const pendBal = await appPool.query(
      `SELECT balance_minor FROM sika.ledger_balances WHERE account_id = $1`,
      [pendingId],
    );
    expect(availBal.rows[0]!.balance_minor).toBe('8500');
    expect(pendBal.rows[0]!.balance_minor).toBe('0');
  });

  it('pool check scheduled daily at 06:00 Africa/Accra in the worker writes pool_balance_snapshots', async () => {
    expect(DAILY_POOL_CHECK_SCHEDULE).toEqual({
      pattern: '0 6 * * *',
      tz: 'Africa/Accra',
    });

    const snap = await worker.runDailyPoolCheck(123n);
    expect(snap.snapshotId).toBeTruthy();

    const row = await appPool.query(
      `SELECT bank_balance_minor, difference_minor FROM sika.pool_balance_snapshots WHERE id = $1`,
      [snap.snapshotId],
    );
    expect(row.rows[0]!.bank_balance_minor).toBe('123');
  });

  it('checkExpiringKycDocuments schedules daily in Africa/Accra and sends 30-day expiry reminders once', async () => {
    expect(DAILY_KYC_EXPIRY_SCHEDULE).toEqual({ pattern: '0 8 * * *', tz: 'Africa/Accra' });

    const orgRes = await appPool.query(
      `INSERT INTO sika.organizations (public_id, type, display_name, support_email)
       VALUES ($1, 'merchant', 'Expiry Test Shop', 'expiry@sika.gh')
       RETURNING id`,
      [`MID-EXP-${Date.now()}`],
    );
    const orgId = orgRes.rows[0]!.id as string;

    const expiringDoc = await appPool.query(
      `INSERT INTO sika.kyc_documents (organization_id, doc_type, storage_key, sha256, status, expires_at)
       VALUES ($1, 'ghana_card_front', 'kyc/exp-1.pdf', 'abc', 'approved', now() + interval '12 days')
       RETURNING id`,
      [orgId],
    );
    const farDoc = await appPool.query(
      `INSERT INTO sika.kyc_documents (organization_id, doc_type, storage_key, sha256, status, expires_at)
       VALUES ($1, 'tin_certificate', 'kyc/far-1.pdf', 'def', 'approved', now() + interval '90 days')
       RETURNING id`,
      [orgId],
    );

    const run1 = await worker.checkExpiringKycDocuments();
    expect(run1.documentIds).toContain(expiringDoc.rows[0]!.id);
    expect(run1.documentIds).not.toContain(farDoc.rows[0]!.id);

    const notif = await appPool.query(
      `SELECT template FROM sika.notifications WHERE organization_id = $1 AND template = 'kyc_document_expiring'`,
      [orgId],
    );
    expect(notif.rowCount).toBe(1);

    const run2 = await worker.checkExpiringKycDocuments();
    expect(run2.documentIds).not.toContain(expiringDoc.rows[0]!.id);
  });
});
