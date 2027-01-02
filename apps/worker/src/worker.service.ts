import https from 'node:https';
import type pg from 'pg';
import { LedgerService, withTransaction } from '@sika/ledger';
import {
  createEmailProviderFromEnv,
  createSmsProviderFromEnv,
  isEmailAllowedInStaging,
  isKnownEmailTemplate,
  renderEmailTemplate,
  renderSikaEmail,
  type EmailProvider,
  type SmsProvider,
} from '@sika/notifications';
import {
  PaystackAdapter,
  SandboxAggregatorAdapter,
  type PaymentProviderAdapter,
} from '@sika/providers';
import {
  decryptField,
  signHmacSha256,
  SsrfBlockedError,
  toMinorUnits,
  validateWebhookUrl,
  type CurrencyCode,
  type ValidatedWebhookTarget,
} from '@sika/shared';

const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_WEBHOOK_RESPONSE_BYTES = 64 * 1024;
const WEBHOOK_TIMEOUT_MS = 10_000;

export const DAILY_POOL_CHECK_SCHEDULE = {
  pattern: '0 6 * * *',
  tz: 'Africa/Accra',
} as const;

export const DAILY_SUSU_DUE_SCHEDULE = {
  pattern: '0 7 * * *',
  tz: 'Africa/Accra',
} as const;

export const DAILY_KYC_EXPIRY_SCHEDULE = {
  pattern: '0 8 * * *',
  tz: 'Africa/Accra',
} as const;

export type WebhookTransport = (
  target: ValidatedWebhookTarget,
  body: string,
  signatureHeader: string,
) => Promise<{ status: number; ok: boolean }>;

function defaultHttpsTransport(
  target: ValidatedWebhookTarget,
  body: string,
  signatureHeader: string,
): Promise<{ status: number; ok: boolean }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: target.resolvedIp,
        port: target.port,
        path: `${target.url.pathname}${target.url.search}`,
        method: 'POST',
        servername: target.hostname, // SNI matches original hostname
        timeout: WEBHOOK_TIMEOUT_MS,
        headers: {
          Host: target.url.host,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'Sika-Signature': signatureHeader,
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        let receivedBytes = 0;
        res.on('data', (chunk: Buffer) => {
          receivedBytes += chunk.length;
          if (receivedBytes > MAX_WEBHOOK_RESPONSE_BYTES) {
            res.destroy(new Error('Webhook response exceeded 64 KB cap'));
          }
        });
        res.on('end', () => {
          // Do not follow 3xx redirects; only 2xx is ok
          resolve({ status, ok: status >= 200 && status < 300 });
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('Webhook request timed out after 10s'));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

export class WorkerService {
  private readonly ledger = new LedgerService();
  private readonly adapters: Map<string, PaymentProviderAdapter>;

  constructor(
    private readonly appPool: pg.Pool,
    private readonly migrationPool: pg.Pool | null,
    private readonly encryptionKeyHex: string,
    private readonly transport: WebhookTransport = defaultHttpsTransport,
  ) {
    const sandbox = new SandboxAggregatorAdapter();
    const paystack = new PaystackAdapter({ secretKey: process.env.PAYSTACK_SECRET_KEY ?? '' });
    this.adapters = new Map<string, PaymentProviderAdapter>([
      ['SandboxAggregatorAdapter', sandbox],
      ['sandbox_aggregator', sandbox],
      ['PaystackAdapter', paystack],
      ['paystack', paystack],
    ]);
  }

  /**
   * 1. Callback sweeper: reprocess provider_callbacks where processed_at IS NULL and > 30s old.
   */
  async sweepStuckCallbacks(): Promise<number> {
    const due = await this.appPool.query(
      `SELECT id FROM sika.provider_callbacks
       WHERE processed_at IS NULL
         AND signature_valid = true
         AND received_at < now() - interval '30 seconds'
       ORDER BY received_at ASC
       LIMIT 50`,
    );

    let processed = 0;
    for (const row of due.rows) {
      const callbackId = String(row.id);
      await withTransaction(this.appPool, async (client) => {
        const cbRes = await client.query(
          `SELECT cb.*, p.adapter_class, p.name AS provider_name
           FROM provider_callbacks cb
           JOIN providers p ON p.id = cb.provider_id
           WHERE cb.id = $1 AND cb.processed_at IS NULL
           FOR UPDATE OF cb SKIP LOCKED`,
          [callbackId],
        );
        if (cbRes.rowCount === 0) return;

        const cb = cbRes.rows[0]!;
        const adapter = this.adapters.get(cb.adapter_class as string);
        if (!adapter) return;
        const parsed = adapter.parseCallback(cb.body as Record<string, unknown>);

        const attemptRes = await client.query(
          `SELECT id, payment_id FROM payment_attempts
           WHERE provider_id = $1 AND provider_reference = $2`,
          [cb.provider_id, parsed.providerReference],
        );
        if (attemptRes.rowCount === 0) {
          await client.query(
            `UPDATE provider_callbacks SET processed_at = now(), processing_error = 'payment_attempt not found' WHERE id = $1`,
            [callbackId],
          );
          processed++;
          return;
        }

        const attempt = attemptRes.rows[0]!;
        const payRes = await client.query(`SELECT * FROM payments WHERE id = $1 FOR UPDATE`, [
          attempt.payment_id,
        ]);
        const payment = payRes.rows[0]!;

        if (parsed.status === 'succeeded') {
          const amountMinor = toMinorUnits(payment.amount_minor as string);
          if (
            (parsed.amountMinor !== undefined && parsed.amountMinor !== amountMinor) ||
            (parsed.currency !== undefined && parsed.currency !== (payment.currency as string))
          ) {
            await client.query(
              `UPDATE provider_callbacks SET processed_at = now(), processing_error = 'Callback amount/currency mismatch' WHERE id = $1`,
              [callbackId],
            );
            processed++;
            return;
          }

          if (payment.status !== 'succeeded') {
            const wasExpired = payment.status === 'expired';
            await client.query(`UPDATE payments SET status = 'succeeded' WHERE id = $1`, [
              payment.id,
            ]);
            await client.query(
              `UPDATE payment_attempts SET status = 'succeeded', completed_at = COALESCE(completed_at, now()) WHERE id = $1`,
              [attempt.id],
            );

            const feeMinor = toMinorUnits(payment.fee_minor as string);
            const netMinor = amountMinor - feeMinor;
            const currency = payment.currency as CurrencyCode;
            const livemode = payment.livemode as boolean;

            const clearing = await this.ledger.ensureAccount(client, {
              ownerType: 'provider',
              ownerId: cb.provider_id as string,
              purpose: 'provider_clearing',
              currency,
              livemode,
              normalBalance: 'debit',
              allowNegative: true,
              name: `${livemode ? 'Live' : 'Sandbox'} Clearing: ${cb.provider_name as string}`,
            });
            const merchantPending = await this.ledger.ensureAccount(client, {
              ownerType: 'organization',
              ownerId: payment.organization_id as string,
              purpose: 'pending',
              currency,
              livemode,
              normalBalance: 'credit',
              allowNegative: false,
              name: `Org ${payment.organization_id as string} (${livemode ? 'live' : 'test'} pending)`,
            });
            const platformFees = await this.ledger.ensureAccount(client, {
              ownerType: 'platform',
              ownerId: null,
              purpose: 'fees_revenue',
              currency,
              livemode,
              normalBalance: 'credit',
              allowNegative: false,
              name: `${livemode ? 'Live' : 'Sandbox'} Platform Fees Revenue (${currency})`,
            });

            const lines: Array<{ accountId: string; direction: 'debit' | 'credit'; amountMinor: bigint }> = [
              { accountId: clearing.id, direction: 'debit', amountMinor },
              { accountId: merchantPending.id, direction: 'credit', amountMinor: netMinor },
            ];
            if (feeMinor > 0n) {
              lines.push({ accountId: platformFees.id, direction: 'credit', amountMinor: feeMinor });
            }

            await this.ledger.postJournal(client, {
              type: 'payment_capture',
              description: `Capture ${payment.reference as string}`,
              currency,
              livemode,
              sourceType: 'payment',
              sourceId: payment.id as string,
              idempotencyKey: `payment:${payment.id as string}:capture`,
              lines,
            });

            if (wasExpired) {
              const assessRes = await client.query(
                `INSERT INTO risk_assessments
                   (subject_type, subject_id, organization_id, score, decision, signals)
                 VALUES ('payment', $1, $2, 70, 'review', $3::jsonb)
                 RETURNING id`,
                [
                  payment.id,
                  payment.organization_id,
                  JSON.stringify([
                    {
                      rule: 'late_success_after_expiry',
                      weight: 70,
                      detail: 'Provider succeeded callback arrived after payment expired',
                    },
                  ]),
                ],
              );
              await client.query(`INSERT INTO review_cases (assessment_id) VALUES ($1)`, [
                assessRes.rows[0]!.id,
              ]);
              await client.query(
                `INSERT INTO notifications (organization_id, channel, destination, template, variables)
                 VALUES ($1, 'email', 'ops@sika.gh', 'ops_late_success_after_expiry', $2::jsonb)`,
                [
                  payment.organization_id,
                  JSON.stringify({ paymentReference: payment.reference }),
                ],
              );
            }
          }
        } else if (['initiated', 'requires_action', 'pending'].includes(payment.status as string)) {
          await client.query(
            `UPDATE payments SET status = 'failed', failure_code = $1, failure_message = $2 WHERE id = $3`,
            [
              parsed.failureCode ?? 'provider_failed',
              parsed.failureMessage ?? 'Payment failed',
              payment.id,
            ],
          );
          await client.query(
            `UPDATE payment_attempts SET status = 'failed', completed_at = COALESCE(completed_at, now()) WHERE id = $1`,
            [attempt.id],
          );
        }

        await client.query(`UPDATE provider_callbacks SET processed_at = now() WHERE id = $1`, [
          callbackId,
        ]);
        processed++;
      });
    }

    return processed;
  }

  /**
   * 2. Payment expiry: queries provider first before expiring timed-out prompts.
   *    - provider says succeeded -> mark succeeded and credit merchant
   *    - provider says failed / not found -> mark expired (pin_timeout)
   *    - provider unreachable / unknown -> leave pending, retry next run
   */
  async expireTimedOutPayments(adapterOverride?: PaymentProviderAdapter): Promise<number> {
    const dueRes = await this.appPool.query<{
      id: string;
      reference: string;
      organization_id: string;
      livemode: boolean;
      amount_minor: string;
      fee_minor: string;
      currency: string;
      attempt_id: string | null;
      provider_id: string | null;
      provider_reference: string | null;
      adapter_class: string | null;
      provider_name: string | null;
    }>(
      `SELECT p.id, p.reference, p.organization_id, p.livemode, p.amount_minor, p.fee_minor, p.currency,
              pa.id AS attempt_id, pa.provider_id, pa.provider_reference,
              pr.adapter_class, pr.name AS provider_name
       FROM sika.payments p
       LEFT JOIN LATERAL (
         SELECT id, provider_id, provider_reference
         FROM sika.payment_attempts
         WHERE payment_id = p.id
         ORDER BY attempt_number DESC
         LIMIT 1
       ) pa ON true
       LEFT JOIN sika.providers pr ON pr.id = pa.provider_id
       WHERE p.status IN ('initiated', 'requires_action', 'pending')
         AND p.expires_at IS NOT NULL
         AND p.expires_at <= now()
       ORDER BY p.expires_at ASC
       LIMIT 50`,
    );

    let transitioned = 0;

    for (const row of dueRes.rows) {
      let queryStatus: 'succeeded' | 'failed' | 'pending' | 'unknown' = 'failed';

      if (row.provider_reference) {
        const adapter =
          adapterOverride ?? (row.adapter_class ? this.adapters.get(row.adapter_class) : undefined);
        if (adapter) {
          try {
            const q = await adapter.queryTransaction(row.provider_reference);
            queryStatus = q.status;
          } catch {
            // Provider unreachable -> leave pending and retry next run
            continue;
          }
        }
      }

      if (queryStatus === 'unknown' || queryStatus === 'pending') {
        continue;
      }

      const changed = await withTransaction(this.appPool, async (client) => {
        const lockRes = await client.query<{ status: string }>(
          `SELECT status FROM sika.payments WHERE id = $1 FOR UPDATE`,
          [row.id],
        );
        if (
          lockRes.rowCount === 0 ||
          !['initiated', 'requires_action', 'pending'].includes(lockRes.rows[0]!.status)
        ) {
          return false;
        }

        if (queryStatus === 'succeeded') {
          await client.query(`UPDATE sika.payments SET status = 'succeeded' WHERE id = $1`, [row.id]);
          if (row.attempt_id) {
            await client.query(
              `UPDATE sika.payment_attempts
               SET status = 'succeeded', completed_at = COALESCE(completed_at, now())
               WHERE id = $1`,
              [row.attempt_id],
            );
          }

          const amountMinor = toMinorUnits(row.amount_minor);
          const feeMinor = toMinorUnits(row.fee_minor);
          const netMinor = amountMinor - feeMinor;
          const currency = row.currency as CurrencyCode;

          const clearing = await this.ledger.ensureAccount(client, {
            ownerType: 'provider',
            ownerId: row.provider_id,
            purpose: 'provider_clearing',
            currency,
            livemode: row.livemode,
            normalBalance: 'debit',
            allowNegative: true,
            name: `${row.livemode ? 'Live' : 'Sandbox'} Clearing: ${row.provider_name ?? 'Provider'}`,
          });
          const merchantPending = await this.ledger.ensureAccount(client, {
            ownerType: 'organization',
            ownerId: row.organization_id,
            purpose: 'pending',
            currency,
            livemode: row.livemode,
            normalBalance: 'credit',
            allowNegative: false,
            name: `Org ${row.organization_id} (${row.livemode ? 'live' : 'test'} pending)`,
          });
          const platformFees = await this.ledger.ensureAccount(client, {
            ownerType: 'platform',
            ownerId: null,
            purpose: 'fees_revenue',
            currency,
            livemode: row.livemode,
            normalBalance: 'credit',
            allowNegative: false,
            name: `${row.livemode ? 'Live' : 'Sandbox'} Platform Fees Revenue (${currency})`,
          });

          const lines: Array<{ accountId: string; direction: 'debit' | 'credit'; amountMinor: bigint }> = [
            { accountId: clearing.id, direction: 'debit', amountMinor },
            { accountId: merchantPending.id, direction: 'credit', amountMinor: netMinor },
          ];
          if (feeMinor > 0n) {
            lines.push({ accountId: platformFees.id, direction: 'credit', amountMinor: feeMinor });
          }

          await this.ledger.postJournal(client, {
            type: 'payment_capture',
            description: `Capture ${row.reference}`,
            currency,
            livemode: row.livemode,
            sourceType: 'payment',
            sourceId: row.id,
            idempotencyKey: `payment:${row.id}:capture`,
            lines,
          });
          return true;
        }

        // Provider confirmed failed / not found -> mark expired
        await client.query(
          `UPDATE sika.payments
           SET status = 'expired', failure_code = 'pin_timeout', failure_message = 'Customer prompt expired'
           WHERE id = $1`,
          [row.id],
        );
        if (row.attempt_id) {
          await client.query(
            `UPDATE sika.payment_attempts
             SET status = 'timeout', completed_at = COALESCE(completed_at, now())
             WHERE id = $1`,
            [row.attempt_id],
          );
        }
        return true;
      });

      if (changed) transitioned++;
    }

    return transitioned;
  }

  /**
   * 3. Merchant webhook delivery: signs with Sika-Signature: t=...,v1=...,
   *    exponential backoff up to 3 days, then marks gave_up and emails merchant.
   */
  async deliverDueWebhooks(): Promise<number> {
    const dueRes = await this.appPool.query(
      `SELECT id FROM sika.webhook_deliveries
       WHERE status IN ('pending', 'failed')
         AND next_attempt_at <= now()
       ORDER BY next_attempt_at ASC
       LIMIT 50`,
    );

    let handled = 0;
    for (const row of dueRes.rows) {
      const deliveryId = row.id as string;
      const didRun = await withTransaction(this.appPool, async (client) => {
        const res = await client.query(
          `SELECT wd.*, we.url, we.signing_secret_ciphertext, we.organization_id,
                  e.type AS event_type, e.payload AS event_payload, e.livemode,
                  o.support_email, o.display_name
           FROM webhook_deliveries wd
           JOIN webhook_endpoints we ON we.id = wd.endpoint_id
           JOIN events e ON e.id = wd.event_id
           JOIN organizations o ON o.id = we.organization_id
           WHERE wd.id = $1 AND wd.status IN ('pending', 'failed')
           FOR UPDATE OF wd SKIP LOCKED`,
          [deliveryId],
        );
        if (res.rowCount === 0) return false;
        const d = res.rows[0]!;

        const secret = decryptField(
          d.signing_secret_ciphertext as Buffer,
          this.encryptionKeyHex,
        );
        const bodyObj = {
          id: d.event_id,
          type: d.event_type,
          livemode: d.livemode,
          data: d.event_payload,
        };
        const bodyStr = JSON.stringify(bodyObj);
        const timestamp = Math.floor(Date.now() / 1000);
        const sig = signHmacSha256(`${timestamp}.${bodyStr}`, secret);
        const signatureHeader = `t=${timestamp},v1=${sig}`;

        let httpStatus: number | null = null;
        let errorMsg: string | null = null;
        let ok = false;

        try {
          const target = await validateWebhookUrl(d.url as string);
          const resp = await this.transport(target, bodyStr, signatureHeader);
          httpStatus = resp.status;
          ok = resp.ok;
          if (!ok) errorMsg = `HTTP ${resp.status}`;
        } catch (err: unknown) {
          errorMsg =
            err instanceof SsrfBlockedError
              ? `SSRF blocked: ${err.message}`
              : err instanceof Error
                ? err.message
                : 'Network error';
        }

        if (ok) {
          await client.query(
            `UPDATE webhook_deliveries
             SET status = 'delivered',
                 attempt_count = attempt_count + 1,
                 last_http_status = $1,
                 last_error = NULL,
                 delivered_at = now()
             WHERE id = $2`,
            [httpStatus, deliveryId],
          );
        } else {
          const nextAttemptCount = Number(d.attempt_count) + 1;
          const ageMs = Date.now() - new Date(d.created_at as string).getTime();

          if (ageMs >= THREE_DAYS_MS) {
            await client.query(
              `UPDATE webhook_deliveries
               SET status = 'gave_up',
                   attempt_count = $1,
                   last_http_status = $2,
                   last_error = $3
               WHERE id = $4`,
              [nextAttemptCount, httpStatus, errorMsg, deliveryId],
            );

            const dest = (d.support_email as string | null) ?? 'merchant@sika.gh';
            await client.query(
              `INSERT INTO notifications
                 (organization_id, channel, destination, template, variables)
               VALUES ($1, 'email', $2, 'webhook_gave_up', $3::jsonb)`,
              [
                d.organization_id,
                dest,
                JSON.stringify({
                  organizationName: d.display_name,
                  eventId: d.event_id,
                  eventType: d.event_type,
                  endpointUrl: d.url,
                  lastError: errorMsg,
                }),
              ],
            );
          } else {
            const backoffSec = Math.min(21600, 30 * 2 ** (nextAttemptCount - 1));
            await client.query(
              `UPDATE webhook_deliveries
               SET status = 'failed',
                   attempt_count = $1,
                   last_http_status = $2,
                   last_error = $3,
                   next_attempt_at = now() + make_interval(secs => $4)
               WHERE id = $5`,
              [nextAttemptCount, httpStatus, errorMsg, backoffSec, deliveryId],
            );
          }
        }
        return true;
      });
      if (didRun) handled++;
    }
    return handled;
  }

  /**
   * 4. Monthly partitions for api_request_logs and audit_logs (connects with MIGRATION_DATABASE_URL).
   */
  async ensureMonthlyPartitions(referenceDate = new Date()): Promise<string[]> {
    if (!this.migrationPool) {
      throw new Error('MIGRATION_DATABASE_URL pool is required for monthly partition maintenance');
    }

    const created: string[] = [];
    const tables = ['api_request_logs', 'audit_logs'] as const;

    for (const offsetMonths of [0, 1]) {
      const start = new Date(
        Date.UTC(referenceDate.getUTCFullYear(), referenceDate.getUTCMonth() + offsetMonths, 1),
      );
      const end = new Date(
        Date.UTC(
          referenceDate.getUTCFullYear(),
          referenceDate.getUTCMonth() + offsetMonths + 1,
          1,
        ),
      );
      const suffix = `${start.getUTCFullYear()}_${String(start.getUTCMonth() + 1).padStart(2, '0')}`;

      for (const table of tables) {
        const partName = `${table}_${suffix}`;
        const exists = await this.migrationPool.query(
          `SELECT 1 FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'sika' AND c.relname = $1`,
          [partName],
        );
        if (exists.rowCount && exists.rowCount > 0) continue;

        await this.migrationPool.query(
          `CREATE TABLE IF NOT EXISTS sika.${partName}
           PARTITION OF sika.${table}
           FOR VALUES FROM ('${start.toISOString()}') TO ('${end.toISOString()}')`,
        );
        await this.migrationPool.query(
          `GRANT SELECT, INSERT, UPDATE ON TABLE sika.${partName} TO sika_app`,
        );
        created.push(partName);
      }
    }

    return created;
  }

  /**
   * 5. Cleanup expired idempotency_keys and old otp_challenges (uses sika_app DELETE grants).
   */
  async cleanupExpiredRecords(): Promise<{ idempotencyKeys: number; otpChallenges: number }> {
    const idemRes = await this.appPool.query(
      `DELETE FROM sika.idempotency_keys WHERE expires_at <= now()`,
    );
    const otpRes = await this.appPool.query(
      `DELETE FROM sika.otp_challenges WHERE expires_at < now() - interval '1 day'`,
    );
    return {
      idempotencyKeys: idemRes.rowCount ?? 0,
      otpChallenges: otpRes.rowCount ?? 0,
    };
  }

  /**
   * 6. Automatically release held settlement batches after NEW_MERCHANT_HOLD_DAYS (default 1 day).
   */
  async releaseExpiredSettlementHolds(
    holdDays = Number(process.env.NEW_MERCHANT_HOLD_DAYS ?? 1),
  ): Promise<number> {
    const heldRes = await this.appPool.query(
      `SELECT id
       FROM sika.settlement_batches
       WHERE status = 'held'
         AND created_at <= now() - make_interval(days => $1)
       ORDER BY created_at ASC
       LIMIT 100`,
      [holdDays],
    );

    let released = 0;
    for (const row of heldRes.rows) {
      const batchId = row.id as string;
      const didRelease = await withTransaction(this.appPool, async (client) => {
        const bRes = await client.query(
          `SELECT * FROM sika.settlement_batches WHERE id = $1 FOR UPDATE SKIP LOCKED`,
          [batchId],
        );
        if (bRes.rowCount === 0) return false;
        const batch = bRes.rows[0]!;
        if (batch.status !== 'held') return false;

        const orgId = batch.organization_id as string;
        const currency = batch.currency as CurrencyCode;
        const netMinor = toMinorUnits(batch.net_minor as string);

        const payRes = await client.query(
          `SELECT COALESCE(bool_or(livemode), true) AS livemode
           FROM sika.payments WHERE settled_in_batch_id = $1`,
          [batchId],
        );
        const livemode = Boolean(payRes.rows[0]?.livemode ?? true);

        const pendingAcct = await this.ledger.ensureAccount(client, {
          ownerType: 'organization',
          ownerId: orgId,
          purpose: 'pending',
          currency,
          livemode,
          normalBalance: 'credit',
          allowNegative: false,
          name: `Org ${orgId} (${livemode ? 'live' : 'test'} pending)`,
        });
        const availableAcct = await this.ledger.ensureAccount(client, {
          ownerType: 'organization',
          ownerId: orgId,
          purpose: 'available',
          currency,
          livemode,
          normalBalance: 'credit',
          allowNegative: false,
          name: `Org ${orgId} (${livemode ? 'live' : 'test'} available)`,
        });

        await client.query(
          `UPDATE sika.settlement_batches SET status = 'paid', hold_reason = NULL WHERE id = $1`,
          [batchId],
        );

        if (netMinor > 0n) {
          await this.ledger.postJournal(client, {
            type: 'settlement',
            description: `Auto-release held settlement batch ${batchId}`,
            currency,
            livemode,
            sourceType: 'settlement_batch',
            sourceId: batchId,
            idempotencyKey: `settlement:${batchId}:release`,
            lines: [
              { accountId: pendingAcct.id, direction: 'debit', amountMinor: netMinor },
              { accountId: availableAcct.id, direction: 'credit', amountMinor: netMinor },
            ],
          });
        }
        return true;
      });
      if (didRelease) released += 1;
    }

    return released;
  }

  /**
   * 7. Daily pool check (06:00 Africa/Accra): write pool_balance_snapshots and alert ops if discrepancy != 0.
   */
  async runDailyPoolCheck(bankBalanceOverrideMinor?: bigint): Promise<{
    snapshotId: string;
    differenceMinor: string;
  }> {
    return withTransaction(this.appPool, async (client) => {
      const liabRes = await client.query(
        `SELECT COALESCE(SUM(lb.balance_minor), 0)::bigint AS total_liabilities
         FROM sika.ledger_accounts la
         JOIN sika.ledger_balances lb ON lb.account_id = la.id
         WHERE la.currency = 'GHS'
           AND la.livemode = true
           AND la.owner_type IN ('organization', 'wallet')
           AND la.purpose IN ('available', 'pending', 'reserve', 'payout_clearing')`,
      );
      const liabilitiesMinor = toMinorUnits(liabRes.rows[0]!.total_liabilities as string);

      const poolRes = await client.query(
        `SELECT COALESCE(SUM(lb.balance_minor), 0)::bigint AS pool_bal
         FROM sika.ledger_accounts la
         JOIN sika.ledger_balances lb ON lb.account_id = la.id
         WHERE la.currency = 'GHS'
           AND la.livemode = true
           AND la.owner_type = 'platform'
           AND la.purpose = 'pool'`,
      );
      const bankMinor =
        bankBalanceOverrideMinor ?? toMinorUnits(poolRes.rows[0]!.pool_bal as string);

      const snapRes = await client.query(
        `INSERT INTO sika.pool_balance_snapshots
           (currency, bank_balance_minor, in_transit_minor, ledger_liabilities_minor)
         VALUES ('GHS', $1, 0, $2)
         RETURNING id, difference_minor`,
        [bankMinor.toString(), liabilitiesMinor.toString()],
      );
      const snap = snapRes.rows[0]!;
      const diff = BigInt(snap.difference_minor as string);

      if (diff !== 0n) {
        await client.query(
          `INSERT INTO sika.notifications
             (channel, destination, template, variables, status, sent_at)
           VALUES ('email', 'ops-alerts@sika.gh', 'pool_discrepancy_alert', $1::jsonb, 'sent', now())`,
          [JSON.stringify({ snapshotId: snap.id, currency: 'GHS', differenceMinor: diff.toString() })],
        );
      }

      return {
        snapshotId: snap.id as string,
        differenceMinor: diff.toString(),
      };
    });
  }

  /**
   * 7. Daily Susu due-date reminders + post-grace partial payout & owed tracking (Africa/Accra).
   */
  async processSusuDueCycles(options?: { asOfDate?: string; graceDays?: number }) {
    const graceDays = options?.graceDays ?? Number(process.env.SUSU_GRACE_DAYS ?? 2);
    const asOfDateSql = options?.asOfDate ? `$1::date` : `(now() AT TIME ZONE 'Africa/Accra')::date`;
    const baseParams: unknown[] = options?.asOfDate ? [options.asOfDate] : [];

    return withTransaction(this.appPool, async (client) => {
      const dueCycles = await client.query(
        `SELECT sc.*, sg.name AS group_name, sg.contribution_minor, sg.pot_ledger_account_id,
                la.livemode
         FROM sika.susu_cycles sc
         JOIN sika.susu_groups sg ON sg.id = sc.group_id
         JOIN sika.ledger_accounts la ON la.id = sg.pot_ledger_account_id
         WHERE sc.paid_out_at IS NULL
           AND sc.due_date <= ${asOfDateSql}
           AND sg.status = 'active'
         ORDER BY sc.due_date ASC
         FOR UPDATE OF sc`,
        baseParams,
      );

      let remindersSent = 0;
      let cyclesPaidOut = 0;
      let owedRecorded = 0;

      for (const cycle of dueCycles.rows) {
        const membersRes = await client.query(
          `SELECT sm.user_id, sm.wallet_id, sm.payout_position, u.phone_e164
           FROM sika.susu_members sm
           JOIN sika.users u ON u.id = sm.user_id
           WHERE sm.group_id = $1 AND sm.left_at IS NULL
           ORDER BY sm.payout_position ASC`,
          [cycle.group_id],
        );

        const paidRes = await client.query(
          `SELECT user_id, amount_minor FROM sika.susu_contributions
           WHERE cycle_id = $1 AND paid_at IS NOT NULL`,
          [cycle.id],
        );
        const paidSet = new Set(paidRes.rows.map((r) => r.user_id as string));
        const unpaidMembers = membersRes.rows.filter((m) => !paidSet.has(m.user_id as string));

        for (const unpaid of unpaidMembers) {
          const alreadyReminded = await client.query(
            `SELECT 1 FROM sika.notifications
             WHERE user_id = $1 AND template = 'susu_reminder'
               AND variables->>'cycleId' = $2
             LIMIT 1`,
            [unpaid.user_id, cycle.id],
          );
          if (alreadyReminded.rowCount === 0) {
            await client.query(
              `INSERT INTO sika.notifications (user_id, channel, destination, template, variables)
               VALUES ($1, 'sms', $2, 'susu_reminder', $3::jsonb)`,
              [
                unpaid.user_id,
                unpaid.phone_e164,
                JSON.stringify({
                  groupId: cycle.group_id,
                  groupName: cycle.group_name,
                  cycleId: cycle.id,
                  cycleNumber: cycle.cycle_number,
                  amountMinor: String(cycle.contribution_minor),
                }),
              ],
            );
            remindersSent++;
          }
        }

        const graceCheck = await client.query(
          `SELECT (${asOfDateSql} >= ($${baseParams.length + 1}::date + $${baseParams.length + 2}::int)) AS past_grace`,
          [...baseParams, cycle.due_date, graceDays],
        );
        if (!graceCheck.rows[0]?.past_grace) continue;

        for (const unpaid of unpaidMembers) {
          const ins = await client.query(
            `INSERT INTO sika.susu_contributions (cycle_id, user_id, amount_minor, paid_at)
             VALUES ($1, $2, $3, NULL)
             ON CONFLICT (cycle_id, user_id) DO NOTHING`,
            [cycle.id, unpaid.user_id, String(cycle.contribution_minor)],
          );
          if (ins.rowCount && ins.rowCount > 0) owedRecorded++;
        }

        const collectedMinor = paidRes.rows.reduce(
          (sum, r) => sum + toMinorUnits(r.amount_minor as string),
          0n,
        );
        if (collectedMinor > 0n) {
          const recipientWallet = await this.ledger.ensureAccount(client, {
            ownerType: 'wallet',
            ownerId: cycle.recipient_user_id as string,
            purpose: 'available',
            currency: 'GHS',
            livemode: Boolean(cycle.livemode),
            normalBalance: 'credit',
            allowNegative: false,
            name: `Wallet ${cycle.recipient_user_id as string} (${Boolean(cycle.livemode) ? 'live' : 'test'} GHS)`,
          });
          await this.ledger.postJournal(client, {
            type: 'susu_payout',
            description: `Susu payout ${cycle.group_name as string} cycle ${cycle.cycle_number as number} (after grace)`,
            currency: 'GHS',
            livemode: Boolean(cycle.livemode),
            sourceType: 'susu_cycle',
            sourceId: cycle.id as string,
            idempotencyKey: `susu_cycle:${cycle.id as string}:payout`,
            lines: [
              {
                accountId: cycle.pot_ledger_account_id as string,
                direction: 'debit',
                amountMinor: collectedMinor,
              },
              {
                accountId: recipientWallet.id,
                direction: 'credit',
                amountMinor: collectedMinor,
              },
            ],
          });
        }

        await client.query(`UPDATE sika.susu_cycles SET paid_out_at = now() WHERE id = $1`, [
          cycle.id,
        ]);

        const nextCycleNum = (cycle.cycle_number as number) + 1;
        const nextMember = membersRes.rows[(nextCycleNum - 1) % membersRes.rows.length];
        if (nextMember) {
          await client.query(
            `INSERT INTO sika.susu_cycles (group_id, cycle_number, due_date, recipient_user_id)
             VALUES ($1, $2, ($3::date + 7), $4)
             ON CONFLICT (group_id, cycle_number) DO NOTHING`,
            [cycle.group_id, nextCycleNum, cycle.due_date, nextMember.user_id],
          );
        }
        cyclesPaidOut++;
      }

      return { remindersSent, cyclesPaidOut, owedRecorded, graceDays };
    });
  }

  /**
   * Daily Africa/Accra job: finds approved KYC documents expiring within 30 days
   * that haven't been reminded yet, queues a notification, and sets expiry_reminded_at.
   */
  async checkExpiringKycDocuments(): Promise<{ remindedCount: number; documentIds: string[] }> {
    return withTransaction(this.appPool, async (client) => {
      const res = await client.query(
        `SELECT kd.id, kd.organization_id, kd.doc_type, kd.expires_at,
                o.display_name, o.support_email, o.support_phone
         FROM sika.kyc_documents kd
         JOIN sika.organizations o ON o.id = kd.organization_id
         WHERE kd.status = 'approved'
           AND kd.expires_at IS NOT NULL
           AND kd.expires_at <= now() + interval '30 days'
           AND kd.expiry_reminded_at IS NULL
         FOR UPDATE OF kd`,
      );

      for (const row of res.rows) {
        const recipient =
          (row.support_email as string | null) ??
          (row.support_phone as string | null) ??
          (row.organization_id as string);
        const channel = row.support_email ? 'email' : 'sms';
        await client.query(
          `INSERT INTO sika.notifications (organization_id, channel, destination, template, variables, status)
           VALUES ($1, $2::sika.notify_channel, $3, 'kyc_document_expiring', $4::jsonb, 'queued')`,
          [
            row.organization_id,
            channel,
            recipient,
            JSON.stringify({
              docType: row.doc_type,
              displayName: row.display_name,
              expiresAt: new Date(row.expires_at as string).toISOString().slice(0, 10),
            }),
          ],
        );
        await client.query(
          `UPDATE sika.kyc_documents SET expiry_reminded_at = now() WHERE id = $1`,
          [row.id],
        );
      }

      return {
        remindedCount: res.rowCount ?? 0,
        documentIds: res.rows.map((r) => r.id as string),
      };
    });
  }

  /**
   * Claims queued email/SMS outbox rows and delivers them via the configured
   * EmailProvider / SmsProvider with exponential backoff (max 5 attempts) and
   * staging EMAIL_ALLOWLIST + bounce checks.
   */
  async deliverQueuedNotifications(
    emailProviderOverride?: EmailProvider,
    smsProviderOverride?: SmsProvider,
  ): Promise<{ sent: number; mailboxOnly: number; bounced: number; retried: number; failed: number }> {
    const emailProvider = emailProviderOverride ?? createEmailProviderFromEnv();
    const smsProvider = smsProviderOverride ?? createSmsProviderFromEnv();
    const allowlist = process.env.EMAIL_ALLOWLIST?.trim();

    const claimed = await withTransaction(this.appPool, async (client) => {
      const sel = await client.query<{
        id: string;
        channel: string;
        destination: string;
        template: string;
        variables: Record<string, unknown>;
        subject: string | null;
        html_body: string | null;
        text_body: string | null;
        tags: string[] | null;
        idempotency_key: string | null;
        attempts: number;
        max_attempts: number;
      }>(
        `SELECT id, channel::text AS channel, destination, template, variables,
                subject, html_body, text_body, tags, idempotency_key,
                attempts, max_attempts
         FROM sika.notifications
         WHERE channel IN ('email', 'sms')
           AND status = 'queued'
           AND next_attempt_at <= now()
         ORDER BY created_at ASC
         LIMIT 25
         FOR UPDATE SKIP LOCKED`,
      );

      if (sel.rows.length > 0) {
        const ids = sel.rows.map((r) => r.id);
        await client.query(
          `UPDATE sika.notifications
           SET attempts = attempts + 1,
               last_attempt_at = now(),
               next_attempt_at = now() + interval '5 minutes'
           WHERE id = ANY($1::uuid[])`,
          [ids],
        );
      }

      return sel.rows.map((r) => ({ ...r, attempts: r.attempts + 1 }));
    });

    let sent = 0;
    let mailboxOnly = 0;
    let bounced = 0;
    let retried = 0;
    let failed = 0;

    for (const row of claimed) {
      if (row.channel === 'sms') {
        try {
          const text =
            row.text_body ??
            (typeof row.variables?.text === 'string'
              ? row.variables.text
              : `Sika notification: ${row.template}`);
          const res = await smsProvider.send({
            to: row.destination,
            text,
            idempotencyKey: row.idempotency_key ?? row.id,
          });
          await this.appPool.query(
            `UPDATE sika.notifications
             SET status = 'sent', sent_at = now(), provider_message_id = $2, error = NULL
             WHERE id = $1`,
            [row.id, res.messageId],
          );
          sent += 1;
        } catch (err) {
          const isFinal = row.attempts >= row.max_attempts;
          const delaySec = Math.pow(2, row.attempts) * 30;
          await this.appPool.query(
            `UPDATE sika.notifications
             SET status = CASE WHEN $2 THEN 'failed'::sika.notify_status ELSE 'queued'::sika.notify_status END,
                 error = $3,
                 next_attempt_at = now() + make_interval(secs => $4)
             WHERE id = $1`,
            [row.id, isFinal, (err as Error).message.slice(0, 500), delaySec],
          );
          if (isFinal) failed += 1;
          else retried += 1;
        }
        continue;
      }

      // Email delivery path
      try {
        const bounceCheck = await this.appPool.query(
          `SELECT 1 FROM sika.email_bounces WHERE LOWER(email) = LOWER($1) LIMIT 1`,
          [row.destination],
        );
        if ((bounceCheck.rowCount ?? 0) > 0) {
          await this.appPool.query(
            `UPDATE sika.notifications
             SET status = 'bounced'::sika.notify_status,
                 bounced_at = now(),
                 error = 'Recipient email previously bounced'
             WHERE id = $1`,
            [row.id],
          );
          bounced += 1;
          continue;
        }

        let subject = row.subject;
        let html = row.html_body;
        let text = row.text_body;
        if (!subject || !html || !text) {
          if (isKnownEmailTemplate(row.template)) {
            const rendered = renderEmailTemplate(row.template, row.variables ?? {});
            subject = rendered.subject;
            html = rendered.html;
            text = rendered.text;
          } else {
            const rendered = renderSikaEmail({
              subject: `Sika notification: ${row.template}`,
              headline: row.template.replace(/_/g, ' '),
              paragraphs: [JSON.stringify(row.variables ?? {})],
              isSecurity: true,
            });
            subject = rendered.subject;
            html = rendered.html;
            text = rendered.text;
          }
        }

        if (allowlist && !isEmailAllowedInStaging(row.destination, allowlist)) {
          await this.appPool.query(
            `UPDATE sika.notifications
             SET status = 'sent',
                 sent_at = now(),
                 mailbox_only = true,
                 provider_message_id = $2,
                 subject = $3,
                 html_body = $4,
                 text_body = $5,
                 error = NULL
             WHERE id = $1`,
            [row.id, `staging_mailbox_${row.id}`, subject, html, text],
          );
          mailboxOnly += 1;
          continue;
        }

        const res = await emailProvider.send({
          to: row.destination,
          subject,
          html,
          text,
          tags: row.tags ?? [row.template],
          idempotencyKey: row.idempotency_key ?? row.id,
        });

        await this.appPool.query(
          `UPDATE sika.notifications
           SET status = 'sent',
               sent_at = now(),
               mailbox_only = $2,
               provider_message_id = $3,
               subject = $4,
               html_body = $5,
               text_body = $6,
               error = NULL
           WHERE id = $1`,
          [row.id, Boolean(res.mailboxOnly), res.messageId, subject, html, text],
        );
        if (res.mailboxOnly) mailboxOnly += 1;
        else sent += 1;
      } catch (err) {
        const isFinal = row.attempts >= row.max_attempts;
        const delaySec = Math.pow(2, row.attempts) * 30;
        await this.appPool.query(
          `UPDATE sika.notifications
           SET status = CASE WHEN $2 THEN 'failed'::sika.notify_status ELSE 'queued'::sika.notify_status END,
               error = $3,
               next_attempt_at = now() + make_interval(secs => $4)
           WHERE id = $1`,
          [row.id, isFinal, (err as Error).message.slice(0, 500), delaySec],
        );
        if (isFinal) failed += 1;
        else retried += 1;
      }
    }

    return { sent, mailboxOnly, bounced, retried, failed };
  }

  /**
   * Step 11C: Daily check for upcoming BoG / FIC regulatory reporting deadlines.
   */
  async checkRegulatoryDeadlines(): Promise<{ reminders: number }> {
    const tpls = await this.appPool.query<{
      id: string;
      code: string;
      name: string;
      due_day_of_month: number;
    }>(`SELECT id, code, name, due_day_of_month FROM sika.regulatory_report_templates WHERE active = true`);

    const now = new Date();
    const dayOfMonth = now.getUTCDate();
    const periodMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    let reminders = 0;

    for (const tpl of tpls.rows) {
      const daysLeft = tpl.due_day_of_month - dayOfMonth;
      if (daysLeft >= 0 && daysLeft <= 3) {
        const sub = await this.appPool.query(
          `SELECT id FROM sika.regulatory_reports
           WHERE template_id = $1 AND period_month = $2 AND status = 'submitted'
           LIMIT 1`,
          [tpl.id, periodMonth],
        );
        if (sub.rowCount === 0) {
          await this.appPool.query(
            `INSERT INTO sika.audit_logs (actor_type, action, entity_type, entity_id, after)
             VALUES ('system', 'worker.regulatory_deadline_reminder', 'regulatory_template', $1, $2::jsonb)`,
            [tpl.id, JSON.stringify({ code: tpl.code, name: tpl.name, periodMonth, daysLeft })],
          );
          reminders += 1;
        }
      }
    }
    return { reminders };
  }

  /**
   * Step 11D: Record daily status snapshot per component for 90-day history.
   */
  async recordDailyStatusSnapshots(): Promise<{ recorded: number }> {
    const threshRes = await this.appPool.query<{
      component_code: string;
      degraded_success_pct: string;
      down_success_pct: string;
    }>(`SELECT component_code, degraded_success_pct, down_success_pct FROM sika.status_thresholds`);

    let recorded = 0;
    for (const t of threshRes.rows) {
      const mRes = await this.appPool.query<{ total: number; ok: number }>(
        t.component_code === 'payouts'
          ? `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status != 'failed')::int AS ok
             FROM sika.payouts WHERE created_at >= CURRENT_DATE`
          : `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'succeeded')::int AS ok
             FROM sika.payments
             WHERE created_at >= CURRENT_DATE
               AND (CASE WHEN rail IN ('card_visa', 'card_mastercard') THEN 'cards' ELSE rail::text END) = $1`,
        t.component_code === 'payouts' ? [] : [t.component_code],
      );
      const total = mRes.rows[0]?.total ?? 0;
      const ok = mRes.rows[0]?.ok ?? 0;
      const pct = total === 0 ? 100 : Math.round((ok / total) * 10000) / 100;
      const status =
        total === 0
          ? 'operational'
          : pct < Number(t.down_success_pct)
            ? 'down'
            : pct < Number(t.degraded_success_pct)
              ? 'degraded'
              : 'operational';

      await this.appPool.query(
        `INSERT INTO sika.status_snapshots (component_code, day, status, success_rate_pct, avg_latency_ms)
         VALUES ($1, CURRENT_DATE, $2, $3, 0)
         ON CONFLICT (component_code, day) DO UPDATE
           SET status = EXCLUDED.status, success_rate_pct = EXCLUDED.success_rate_pct`,
        [t.component_code, status, pct],
      );
      recorded += 1;
    }
    return { recorded };
  }

  /**
   * Step 11E: Hourly merchant health score recalculation (never auto-suspends or auto-holds).
   */
  async recalculateMerchantHealthScores(): Promise<{ updated: number }> {
    const cfgRes = await this.appPool.query<{ amber_threshold: number; red_threshold: number }>(
      `SELECT amber_threshold, red_threshold FROM sika.merchant_health_config WHERE id = 1`,
    );
    const cfg = cfgRes.rows[0] ?? { amber_threshold: 70, red_threshold: 45 };
    const orgs = await this.appPool.query<{ id: string }>(
      `SELECT id FROM sika.organizations WHERE type = 'merchant' AND status IN ('live', 'test', 'pending_review')`,
    );

    let updated = 0;
    for (const org of orgs.rows) {
      const pRes = await this.appPool.query<{ total: number; failed: number }>(
        `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'failed')::int AS failed
         FROM sika.payments WHERE organization_id = $1 AND created_at >= now() - interval '7 days'`,
        [org.id],
      );
      const total = Math.max(1, pRes.rows[0]?.total ?? 0);
      const failed = pRes.rows[0]?.failed ?? 0;
      const declineRate = (pRes.rows[0]?.total ?? 0) > 0 ? failed / total : 0;
      const penalty = declineRate > 0.25 ? Math.min(40, Math.round(declineRate * 60)) : 0;
      const score = Math.max(0, 100 - penalty);
      const band = score < cfg.red_threshold ? 'red' : score < cfg.amber_threshold ? 'amber' : 'healthy';
      const reasons = penalty > 0 ? [`High payment decline rate (${Math.round(declineRate * 100)}%)`] : [];

      await this.appPool.query(
        `INSERT INTO sika.merchant_health_scores (organization_id, score, band, top_reasons, metrics, suggested_actions)
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, '[]'::jsonb)`,
        [org.id, score, band, JSON.stringify(reasons), JSON.stringify({ declineRate })],
      );
      updated += 1;
    }
    return { updated };
  }
}
