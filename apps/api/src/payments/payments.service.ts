import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type pg from 'pg';
import { Redis } from 'ioredis';
import { LedgerService, withTransaction } from '@sika/ledger';
import {
  PaystackAdapter,
  SandboxAggregatorAdapter,
  SecondarySandboxAdapter,
  type InitiateCollectionResult,
  type PaymentProviderAdapter,
} from '@sika/providers';
import { CircuitBreakerService } from './circuit-breaker.service.js';
import {
  assertPositiveMinor,
  calculateFeeMinor,
  generateReference,
  hashForLookup,
  normalizeGhanaPhone,
  toMinorUnits,
  type CurrencyCode,
  type RailCode,
} from '@sika/shared';
import { loadConfig } from '../config.js';
import { PG_POOL } from '../database/database.module.js';
import type { ApiContext } from '../developer/developer.types.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

const MOMO_RAILS = new Set<RailCode>(['mtn_momo', 'telecel_cash', 'at_money']);
const SUPPORTED_RAILS = new Set<RailCode>([
  'mtn_momo',
  'telecel_cash',
  'at_money',
  'card_visa',
  'card_mastercard',
]);

@Injectable()
export class PaymentsService {
  private readonly config = loadConfig();
  private readonly adapters: Map<string, PaymentProviderAdapter>;
  private readonly pendingCallbacks = new Map<string, Promise<void>>();

  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(CircuitBreakerService) private readonly breaker: CircuitBreakerService,
  ) {
    const sandbox = new SandboxAggregatorAdapter();
    const secondary = new SecondarySandboxAdapter();
    const paystack = new PaystackAdapter({ secretKey: this.config.paystackSecretKey });
    this.adapters = new Map<string, PaymentProviderAdapter>([
      ['SandboxAggregatorAdapter', sandbox],
      ['sandbox_aggregator', sandbox],
      ['SecondarySandboxAdapter', secondary],
      ['sandbox_secondary', secondary],
      ['PaystackAdapter', paystack],
      ['paystack', paystack],
    ]);
  }

  setAdapterOverride(codeOrClass: string, adapter: PaymentProviderAdapter): void {
    this.adapters.set(codeOrClass, adapter);
  }

  private getAdapter(adapterClassOrCode: string): PaymentProviderAdapter {
    const adapter = this.adapters.get(adapterClassOrCode);
    if (!adapter) {
      throw new Error(`No provider adapter registered for "${adapterClassOrCode}"`);
    }
    return adapter;
  }

  async resolveName(rail: RailCode, phone: string) {
    if (!SUPPORTED_RAILS.has(rail)) {
      throw new BadRequestException(`Unsupported rail: ${rail}`);
    }
    const normalized = MOMO_RAILS.has(rail) ? normalizeGhanaPhone(phone) : phone;
    const adapter = this.getAdapter('sandbox_aggregator');
    const result = await adapter.resolveAccountName(rail, normalized);
    return {
      rail,
      phoneE164: MOMO_RAILS.has(rail) ? normalized : null,
      resolvedName: result.resolvedName,
      verified: result.verified,
    };
  }

  async createPayment(
    ctx: ApiContext,
    input: {
      amountMinor: number | string;
      currency?: CurrencyCode;
      rail: RailCode;
      payerPhone?: string;
      cardToken?: string;
      merchantReference?: string;
      description?: string;
      metadata?: Record<string, unknown>;
      cardNumber?: unknown;
      cvv?: unknown;
      cvc?: unknown;
      pan?: unknown;
    },
    meta: { ip?: string },
  ) {
    // PCI scope enforcement: never accept raw card numbers or CVV
    if (input.cardNumber !== undefined || input.cvv !== undefined || input.cvc !== undefined || input.pan !== undefined) {
      throw new BadRequestException('Raw card numbers and CVV are forbidden; use acquirer cardToken');
    }

    const amountMinor = assertPositiveMinor(input.amountMinor, 'amountMinor');
    const currency: CurrencyCode = input.currency ?? 'GHS';
    if (!['GHS', 'USD'].includes(currency)) {
      throw new BadRequestException(`Unsupported currency: ${currency}`);
    }
    if (!SUPPORTED_RAILS.has(input.rail)) {
      throw new BadRequestException(`Unsupported rail: ${input.rail}`);
    }

    let payerPhoneE164: string | null = null;
    if (MOMO_RAILS.has(input.rail)) {
      if (!input.payerPhone) {
        throw new BadRequestException('payerPhone is required for Mobile Money rails');
      }
      payerPhoneE164 = normalizeGhanaPhone(input.payerPhone);
    } else if (!input.cardToken) {
      throw new BadRequestException('cardToken is required for card rails');
    }

    // 1. Pick healthy provider candidates from routing_rules (weighted traffic_percent + priority fallback + breaker check)
    const routeRes = await this.pool.query<{
      routing_rule_id: string;
      provider_id: string;
      provider_code: string;
      adapter_class: string;
      priority: number;
      traffic_percent: number;
    }>(
      `SELECT rr.id AS routing_rule_id, p.id AS provider_id, p.code AS provider_code, p.adapter_class,
              rr.priority, rr.traffic_percent
       FROM sika.routing_rules rr
       JOIN sika.providers p ON p.id = rr.provider_id
       JOIN sika.provider_rails pr ON pr.provider_id = rr.provider_id AND pr.rail = rr.rail
       WHERE rr.rail = $1 AND rr.livemode = $2 AND rr.active = true AND p.active = true AND pr.active = true AND pr.supports_collect = true
       ORDER BY rr.priority ASC, rr.traffic_percent DESC`,
      [input.rail, ctx.livemode],
    );

    const healthyCandidates: Array<(typeof routeRes.rows)[number] & { breakerState: string }> = [];
    for (const row of routeRes.rows) {
      // PaystackAdapter stays test-only (livemode=false) until enabled
      if (ctx.livemode && row.adapter_class === 'PaystackAdapter') {
        continue;
      }
      const gate = await this.breaker.canAttempt(row.provider_id, row.provider_code, input.rail);
      if (gate.allowed) {
        healthyCandidates.push({ ...row, breakerState: gate.state });
      }
    }

    if (healthyCandidates.length === 0) {
      throw new UnprocessableEntityException(`No healthy route for rail ${input.rail}`);
    }

    // Weighted selection among the highest-priority tier with traffic_percent > 0, else strict priority order
    const topPriority = healthyCandidates[0]!.priority;
    const topTier = healthyCandidates.filter((c) => c.priority === topPriority && c.traffic_percent > 0);
    let orderedCandidates = [...healthyCandidates];
    let routingReason = 'highest_priority_healthy';
    if (topTier.length > 1) {
      const totalWeight = topTier.reduce((acc, c) => acc + c.traffic_percent, 0);
      let roll = Math.random() * totalWeight;
      let chosen = topTier[0]!;
      for (const c of topTier) {
        roll -= c.traffic_percent;
        if (roll <= 0) {
          chosen = c;
          break;
        }
      }
      orderedCandidates = [chosen, ...healthyCandidates.filter((c) => c.routing_rule_id !== chosen.routing_rule_id)];
      routingReason = `weighted_split_${chosen.traffic_percent}pct`;
    } else if (healthyCandidates[0]!.provider_code !== routeRes.rows[0]?.provider_code) {
      routingReason = 'primary_breaker_open_or_restricted';
    }

    const primaryRoute = orderedCandidates[0]!;
    const primaryAdapter = this.getAdapter(primaryRoute.adapter_class);

    // 2. Account holder name lookup before payment
    const identifier = payerPhoneE164 ?? input.cardToken!;
    const nameRes = await primaryAdapter.resolveAccountName(input.rail, identifier);

    // 3. Fee calculation from pricing_rules (round half up to nearest pesewa, min & cap)
    const feeRes = await this.pool.query(
      `SELECT pr.percent_bps, pr.fixed_minor, pr.min_minor, pr.cap_minor
       FROM sika.organization_pricing op
       JOIN sika.pricing_rules pr ON pr.plan_id = op.plan_id
       WHERE op.organization_id = $1
         AND pr.currency = $2
         AND (pr.rail = $3 OR pr.rail IS NULL)
       ORDER BY pr.rail NULLS LAST
       LIMIT 1`,
      [ctx.organizationId, currency, input.rail],
    );

    const feeRule =
      feeRes.rowCount && feeRes.rowCount > 0
        ? {
            percentBps: Number(feeRes.rows[0]!.percent_bps),
            fixedMinor: toMinorUnits(feeRes.rows[0]!.fixed_minor as string),
            minMinor: toMinorUnits(feeRes.rows[0]!.min_minor as string),
            capMinor:
              feeRes.rows[0]!.cap_minor !== null
                ? toMinorUnits(feeRes.rows[0]!.cap_minor as string)
                : null,
          }
        : { percentBps: 195, fixedMinor: 0n, minMinor: 10n, capMinor: 20000n };

    const feeMinor = calculateFeeMinor(amountMinor, feeRule);
    const reference = generateReference('SK');

    // 4. Basic risk scoring (velocity + blocklist + amount)
    const { score, decision, signals } = await this.evaluateRisk(ctx, {
      amountMinor,
      payerPhoneE164,
      ip: meta.ip,
    });

    if (decision === 'block') {
      throw new UnprocessableEntityException('Payment blocked by risk rules');
    }

    // 5. Create payment + attempt in DB, then call provider adapter
    const created = await withTransaction(this.pool, async (client) => {
      const payRes = await client.query(
        `INSERT INTO payments
           (reference, organization_id, livemode, merchant_reference, amount_minor, currency,
            fee_minor, rail, channel, status, payer_phone_e164, payer_name_resolved,
            api_key_id, description, metadata, risk_score, risk_decision, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'api', 'initiated', $9, $10, $11, $12, $13::jsonb, $14, $15, now() + interval '3 minutes')
         RETURNING *`,
        [
          reference,
          ctx.organizationId,
          ctx.livemode,
          input.merchantReference ?? null,
          amountMinor.toString(),
          currency,
          feeMinor.toString(),
          input.rail,
          payerPhoneE164,
          nameRes.resolvedName,
          ctx.apiKeyId,
          input.description ?? null,
          JSON.stringify(input.metadata ?? {}),
          score,
          decision,
        ],
      );
      const payment = payRes.rows[0]!;

      const assessRes = await client.query(
        `INSERT INTO risk_assessments
           (subject_type, subject_id, organization_id, score, decision, signals, ip)
         VALUES ('payment', $1, $2, $3, $4, $5::jsonb, $6::inet)
         RETURNING id`,
        [
          payment.id,
          ctx.organizationId,
          score,
          decision,
          JSON.stringify(signals),
          meta.ip ?? null,
        ],
      );

      if (decision === 'review') {
        await client.query(
          `INSERT INTO review_cases (assessment_id) VALUES ($1)`,
          [assessRes.rows[0]!.id],
        );
      }

      const attemptRes = await client.query(
        `INSERT INTO payment_attempts
           (payment_id, attempt_number, provider_id, routing_rule_id, status)
         VALUES ($1, 1, $2, $3, 'sent')
         RETURNING id`,
        [payment.id, primaryRoute.provider_id, primaryRoute.routing_rule_id],
      );

      return { payment, attemptId: attemptRes.rows[0]!.id as string };
    });

    // Call provider adapter outside DB transaction with safe failover
    let chosenRoute = primaryRoute;
    let activeAttemptId = created.attemptId;
    let fallbackUsed = false;
    const candidatesTried: Array<{ providerCode: string; outcome: string }> = [];
    let providerResult: InitiateCollectionResult;
    let uncertainStayWithFirst = false;

    const callCandidate = async (
      route: (typeof orderedCandidates)[number],
      attemptRef: string,
    ): Promise<{ res?: InitiateCollectionResult; confirmedFailed: boolean; uncertain: boolean; errMsg?: string }> => {
      const adp = this.getAdapter(route.adapter_class);
      try {
        const res = await adp.initiateCollection({
          paymentReference: attemptRef,
          amountMinor,
          currency,
          rail: input.rail,
          payerPhoneE164,
          cardToken: input.cardToken ?? null,
          description: input.description ?? null,
        });
        if (res.status === 'failed') {
          const code = (res.providerStatusCode || '').toUpperCase();
          const isInfraFailure =
            code === 'PROVIDER_ERROR' ||
            code === 'PROVIDER_UNAVAILABLE' ||
            code === 'TIMEOUT' ||
            code === 'GATEWAY_ERROR' ||
            code === 'SYSTEM_ERROR';
          if (isInfraFailure) {
            await this.breaker.recordFailure(route.provider_id, route.provider_code, input.rail, res.providerMessage || code);
            return { res, confirmedFailed: true, uncertain: false };
          }
          // Customer decline (e.g. DECLINED, INSUFFICIENT_FUNDS, WRONG_PIN): do NOT trip breaker or fail over
          await this.breaker.recordSuccess(route.provider_id, route.provider_code, input.rail);
          return { res, confirmedFailed: false, uncertain: false };
        }
        await this.breaker.recordSuccess(route.provider_id, route.provider_code, input.rail);
        return { res, confirmedFailed: false, uncertain: false };
      } catch (err) {
        const errMsg = (err as Error).message || 'provider_timeout';
        await this.breaker.recordFailure(route.provider_id, route.provider_code, input.rail, errMsg);
        // Failover safety: queryTransaction before ever trying a second provider
        try {
          const q = await adp.queryTransaction(attemptRef);
          if (q.status === 'failed') {
            return { confirmedFailed: true, uncertain: false, errMsg };
          }
          // pending or unknown -> stay with first provider
          return { confirmedFailed: false, uncertain: true, errMsg };
        } catch {
          // queryTransaction unreachable -> stay with first provider
          return { confirmedFailed: false, uncertain: true, errMsg };
        }
      }
    };

    const firstCall = await callCandidate(primaryRoute, reference);
    if (firstCall.res && !firstCall.confirmedFailed) {
      providerResult = firstCall.res;
      candidatesTried.push({ providerCode: primaryRoute.provider_code, outcome: firstCall.res.status });
    } else if (firstCall.confirmedFailed && orderedCandidates.length > 1) {
      candidatesTried.push({ providerCode: primaryRoute.provider_code, outcome: 'confirmed_failed' });
      // Mark attempt 1 failed before creating attempt 2 on fallback provider with attempt-scoped reference
      await this.pool.query(
        `UPDATE payment_attempts
         SET provider_reference = COALESCE($1, provider_reference),
             status = 'failed',
             provider_status_code = $2,
             provider_message = $3,
             completed_at = now()
         WHERE id = $4`,
        [
          firstCall.res?.providerReference ?? null,
          firstCall.res?.providerStatusCode ?? 'PROVIDER_ERROR',
          firstCall.res?.providerMessage ?? firstCall.errMsg ?? 'Primary provider failed',
          created.attemptId,
        ],
      );

      const fallbackRoute = orderedCandidates[1]!;
      const att2Res = await this.pool.query<{ id: string }>(
        `INSERT INTO payment_attempts
           (payment_id, attempt_number, provider_id, routing_rule_id, status)
         VALUES ($1, 2, $2, $3, 'sent')
         RETURNING id`,
        [created.payment.id, fallbackRoute.provider_id, fallbackRoute.routing_rule_id],
      );
      activeAttemptId = att2Res.rows[0]!.id;
      chosenRoute = fallbackRoute;
      fallbackUsed = true;
      routingReason = `failover_from_${primaryRoute.provider_code}`;

      const secondCall = await callCandidate(fallbackRoute, `${reference}-a2`);
      if (secondCall.res) {
        providerResult = secondCall.res;
        candidatesTried.push({ providerCode: fallbackRoute.provider_code, outcome: secondCall.res.status });
      } else {
        uncertainStayWithFirst = true;
        providerResult = {
          providerReference: `${reference}-a2`,
          status: 'pending',
          providerStatusCode: 'UNCERTAIN_TIMEOUT',
          providerMessage: secondCall.errMsg ?? 'Awaiting sweeper verification',
          latencyMs: 0,
          costMinor: 0n,
        };
        candidatesTried.push({ providerCode: fallbackRoute.provider_code, outcome: 'uncertain_pending' });
      }
    } else if (firstCall.res) {
      providerResult = firstCall.res;
      candidatesTried.push({ providerCode: primaryRoute.provider_code, outcome: firstCall.res.status });
    } else {
      // Timeout/unknown on first provider with no confirmed failure -> stay with first provider
      uncertainStayWithFirst = firstCall.uncertain;
      candidatesTried.push({
        providerCode: primaryRoute.provider_code,
        outcome: firstCall.uncertain ? 'uncertain_stay_pending' : 'failed',
      });
      providerResult = {
        providerReference: reference,
        status: firstCall.uncertain ? 'pending' : 'failed',
        providerStatusCode: firstCall.uncertain ? 'UNCERTAIN_TIMEOUT' : 'PROVIDER_ERROR',
        providerMessage: firstCall.errMsg ?? 'Provider call failed',
        latencyMs: 0,
        costMinor: 0n,
      };
    }

    const routingDecision = {
      providerCode: chosenRoute.provider_code,
      providerId: chosenRoute.provider_id,
      routingRuleId: chosenRoute.routing_rule_id,
      reason: routingReason,
      fallbackUsed,
      uncertainStayWithFirst,
      candidatesTried,
    };

    const finalPayment = await withTransaction(this.pool, async (client) => {
      await client.query(
        `UPDATE payment_attempts
         SET provider_reference = $1,
             status = $2::attempt_status,
             provider_status_code = $3,
             provider_message = $4,
             latency_ms = $5,
             cost_minor = $6,
             completed_at = CASE WHEN $2::text IN ('succeeded','failed') THEN now() ELSE NULL END
         WHERE id = $7`,
        [
          providerResult.providerReference,
          providerResult.status,
          providerResult.providerStatusCode,
          providerResult.providerMessage,
          providerResult.latencyMs,
          providerResult.costMinor.toString(),
          activeAttemptId,
        ],
      );

      const nextStatus = providerResult.status === 'failed' ? 'failed' : 'pending';
      const updated = await client.query(
        `UPDATE payments
         SET status = $1,
             failure_code = $2,
             failure_message = $3,
             routing_decision = $4::jsonb
         WHERE id = $5
         RETURNING *`,
        [
          nextStatus,
          providerResult.status === 'failed' ? providerResult.providerStatusCode.toLowerCase() : null,
          providerResult.status === 'failed' ? providerResult.providerMessage : null,
          JSON.stringify(routingDecision),
          created.payment.id,
        ],
      );

      return updated.rows[0]!;
    });

    if (finalPayment.status === 'failed') {
      await withTransaction(this.pool, (client) =>
        this.emitEvent(client, {
          organizationId: ctx.organizationId,
          livemode: ctx.livemode,
          type: 'payment.failed',
          entityType: 'payment',
          entityId: finalPayment.id as string,
          payload: this.mapPayment(finalPayment),
        }),
      );
    }

    return {
      ...this.mapPayment(finalPayment),
      providerReference: providerResult.providerReference,
    };
  }

  async getPayment(ctx: ApiContext, reference: string) {
    const res = await this.pool.query(
      `SELECT * FROM sika.payments
       WHERE reference = $1 AND organization_id = $2 AND livemode = $3`,
      [reference, ctx.organizationId, ctx.livemode],
    );
    if (res.rowCount === 0) {
      throw new NotFoundException('Payment not found');
    }
    return this.mapPayment(res.rows[0]!);
  }

  async refundPayment(
    ctx: ApiContext,
    reference: string,
    input: { amountMinor?: number | string; reason?: string },
  ) {
    const payRes = await this.pool.query(
      `SELECT p.*, pa.provider_id, pa.provider_reference, pr.adapter_class
       FROM sika.payments p
       LEFT JOIN sika.payment_attempts pa ON pa.payment_id = p.id AND pa.status = 'succeeded'
       LEFT JOIN sika.providers pr ON pr.id = pa.provider_id
       WHERE p.reference = $1 AND p.organization_id = $2 AND p.livemode = $3
       LIMIT 1`,
      [reference, ctx.organizationId, ctx.livemode],
    );
    if (payRes.rowCount === 0) {
      throw new NotFoundException('Payment not found');
    }
    const payment = payRes.rows[0]!;
    const remaining =
      toMinorUnits(payment.amount_minor as string) - toMinorUnits(payment.refunded_minor as string);
    const refundAmount =
      input.amountMinor !== undefined
        ? assertPositiveMinor(input.amountMinor, 'amountMinor')
        : remaining;

    const refundRef = generateReference('RF');
    const currency = payment.currency as CurrencyCode;
    const livemode = payment.livemode as boolean;

    // Place a fund_hold on the merchant's balance BEFORE calling the provider.
    // Policy: refund from `pending` first (unsettled receipts), then fall back to `available`.
    const { refundRow, debitAccountId, holdId } = await withTransaction(this.pool, async (client) => {
      const merchantPending = await this.ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: ctx.organizationId,
        purpose: 'pending',
        currency,
        livemode,
        normalBalance: 'credit',
        allowNegative: false,
        name: `Org ${ctx.organizationId} (${livemode ? 'live' : 'test'} pending)`,
      });
      const merchantAvailable = await this.ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: ctx.organizationId,
        purpose: 'available',
        currency,
        livemode,
        normalBalance: 'credit',
        allowNegative: false,
        name: `Org ${ctx.organizationId} (${livemode ? 'live' : 'test'} available)`,
      });

      const pendingBal = await this.ledger.getBalance(client, merchantPending.id);
      const availBal = await this.ledger.getBalance(client, merchantAvailable.id);

      let chosenAccountId: string;
      if (pendingBal.availableMinor >= refundAmount) {
        chosenAccountId = merchantPending.id;
      } else if (availBal.availableMinor >= refundAmount) {
        chosenAccountId = merchantAvailable.id;
      } else {
        throw new UnprocessableEntityException(
          `Insufficient merchant balance for refund: requested=${refundAmount}, pending_available=${pendingBal.availableMinor}, available=${availBal.availableMinor}`,
        );
      }

      let createdRefund: Record<string, unknown>;
      try {
        const ins = await client.query(
          `INSERT INTO refunds
             (reference, payment_id, amount_minor, currency, reason, status, provider_id)
           VALUES ($1, $2, $3, $4, $5, 'pending', $6)
           RETURNING *`,
          [
            refundRef,
            payment.id,
            refundAmount.toString(),
            currency,
            input.reason ?? null,
            payment.provider_id ?? null,
          ],
        );
        createdRefund = ins.rows[0]!;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Refund rejected';
        throw new UnprocessableEntityException(msg);
      }

      const hold = await this.ledger.placeHold(client, {
        accountId: chosenAccountId,
        amountMinor: refundAmount,
        reason: `Pending refund ${refundRef}`,
        sourceType: 'refund',
        sourceId: createdRefund.id as string,
      });

      return { refundRow: createdRefund, debitAccountId: chosenAccountId, holdId: hold.id };
    });

    const adapter = this.getAdapter((payment.adapter_class as string | null) ?? 'sandbox_aggregator');
    const adapterRes = await adapter.initiateRefund({
      refundReference: refundRef,
      originalProviderReference: (payment.provider_reference as string | null) ?? '',
      amountMinor: refundAmount,
      currency,
      reason: input.reason ?? null,
    });

    if (adapterRes.status !== 'succeeded') {
      await withTransaction(this.pool, async (client) => {
        await client.query(
          `UPDATE refunds SET status = 'failed', provider_reference = $1 WHERE id = $2`,
          [adapterRes.providerReference, refundRow.id],
        );
        await this.ledger.releaseHold(client, holdId);
        await this.emitEvent(client, {
          organizationId: ctx.organizationId,
          livemode,
          type: 'refund.failed',
          entityType: 'refund',
          entityId: refundRow.id as string,
          payload: {
            id: refundRow.id,
            reference: refundRef,
            paymentId: payment.id,
            paymentReference: payment.reference,
            amountMinor: refundAmount.toString(),
            currency,
          },
        });
      });
      return {
        id: refundRow.id as string,
        reference: refundRef,
        status: 'failed',
        amountMinor: refundAmount.toString(),
      };
    }

    return withTransaction(this.pool, async (client) => {
      await this.ledger.releaseHold(client, holdId);

      const upd = await client.query(
        `UPDATE refunds
         SET status = 'succeeded', provider_reference = $1
         WHERE id = $2
         RETURNING *`,
        [adapterRes.providerReference, refundRow.id],
      );

      const clearing = await this.ledger.ensureAccount(client, {
        ownerType: 'provider',
        ownerId: payment.provider_id as string,
        purpose: 'provider_clearing',
        currency,
        livemode,
        normalBalance: 'debit',
        allowNegative: true,
        name: `Clearing ${payment.provider_id as string}`,
      });

      await this.ledger.postJournal(client, {
        type: 'refund',
        description: `Refund ${refundRef} for ${payment.reference as string}`,
        currency,
        livemode,
        sourceType: 'refund',
        sourceId: refundRow.id as string,
        idempotencyKey: `refund:${refundRow.id as string}:complete`,
        lines: [
          { accountId: debitAccountId, direction: 'debit', amountMinor: refundAmount },
          { accountId: clearing.id, direction: 'credit', amountMinor: refundAmount },
        ],
      });

      await this.emitEvent(client, {
        organizationId: ctx.organizationId,
        livemode,
        type: 'refund.succeeded',
        entityType: 'refund',
        entityId: refundRow.id as string,
        payload: {
          id: refundRow.id,
          reference: refundRef,
          paymentId: payment.id,
          paymentReference: payment.reference,
          amountMinor: refundAmount.toString(),
          currency,
        },
      });

      return {
        id: upd.rows[0]!.id as string,
        reference: refundRef,
        status: upd.rows[0]!.status as string,
        amountMinor: refundAmount.toString(),
        currency,
      };
    });
  }

  /**
   * Stores raw callback FIRST, verifies signature, returns fast, and processes asynchronously.
   */
  async ingestCallback(
    providerCode: string,
    headers: Record<string, string | string[] | undefined>,
    rawBodyString: string,
    body: Record<string, unknown>,
  ): Promise<{ received: true; callbackId: string }> {
    const provRes = await this.pool.query(
      `SELECT id, adapter_class FROM sika.providers WHERE code = $1`,
      [providerCode],
    );
    if (provRes.rowCount === 0) {
      throw new NotFoundException(`Unknown provider: ${providerCode}`);
    }
    const provider = provRes.rows[0]!;
    const adapter = this.getAdapter(provider.adapter_class as string);

    const callbackSecret =
      provider.adapter_class === 'PaystackAdapter'
        ? this.config.paystackSecretKey
        : this.config.sandboxCallbackSecret;

    const signatureValid = adapter.verifyCallbackSignature(
      headers,
      rawBodyString,
      callbackSecret,
    );

    const parsedRef =
      typeof body.providerReference === 'string'
        ? body.providerReference
        : typeof (body.data as Record<string, unknown> | undefined)?.reference === 'string'
          ? String((body.data as Record<string, unknown>).reference)
          : null;

    // Store raw callback BEFORE processing or rejecting
    const ins = await this.pool.query(
      `INSERT INTO sika.provider_callbacks
         (provider_id, provider_reference, signature_valid, headers, body)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)
       RETURNING id`,
      [
        provider.id,
        parsedRef,
        signatureValid,
        JSON.stringify({
          'content-type': headers['content-type'] ?? null,
          'x-sika-sandbox-signature': headers['x-sika-sandbox-signature'] ?? null,
          'x-paystack-signature': headers['x-paystack-signature'] ?? null,
        }),
        JSON.stringify(body),
      ],
    );

    const callbackId = String(ins.rows[0]!.id);
    if (!signatureValid) {
      throw new BadRequestException('Invalid callback signature');
    }

    // Queue background processing (non-blocking)
    const job = new Promise<void>((resolve) => {
      setImmediate(() => {
        this.processCallback(callbackId)
          .catch((err) => {
            this.pool
              .query(`UPDATE sika.provider_callbacks SET processing_error = $1 WHERE id = $2`, [
                err instanceof Error ? err.message : String(err),
                callbackId,
              ])
              .catch(() => undefined);
          })
          .finally(resolve);
      });
    });
    this.pendingCallbacks.set(callbackId, job);
    job.finally(() => this.pendingCallbacks.delete(callbackId));

    return { received: true, callbackId };
  }

  /**
   * Exposed for tests to await background callback job completion deterministically.
   */
  async flushPendingCallbacks(): Promise<void> {
    while (this.pendingCallbacks.size > 0) {
      await Promise.all([...this.pendingCallbacks.values()]);
    }
  }

  async processCallback(callbackId: string): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const cbRes = await client.query(
        `SELECT cb.*, p.adapter_class, p.name AS provider_name
         FROM provider_callbacks cb
         JOIN providers p ON p.id = cb.provider_id
         WHERE cb.id = $1
         FOR UPDATE OF cb`,
        [callbackId],
      );
      if (cbRes.rowCount === 0) return;
      const cb = cbRes.rows[0]!;
      if (cb.processed_at !== null || cb.signature_valid !== true) return;

      const adapter = this.getAdapter(cb.adapter_class as string);
      const parsed = adapter.parseCallback(cb.body as Record<string, unknown>);

      const attemptRes = await client.query(
        `SELECT id, payment_id FROM payment_attempts
         WHERE provider_id = $1 AND provider_reference = $2`,
        [cb.provider_id, parsed.providerReference],
      );
      if (attemptRes.rowCount === 0) {
        const handledTransfer = await this.processTransferCallbackInTx(client, parsed, callbackId);
        if (handledTransfer) return;

        await client.query(
          `UPDATE provider_callbacks SET processed_at = now(), processing_error = 'payment_attempt not found' WHERE id = $1`,
          [callbackId],
        );
        return;
      }

      const attempt = attemptRes.rows[0]!;
      const payRes = await client.query(
        `SELECT * FROM payments WHERE id = $1 FOR UPDATE`,
        [attempt.payment_id],
      );
      const payment = payRes.rows[0]!;

      if (parsed.status === 'succeeded') {
        const paymentAmountMinor = toMinorUnits(payment.amount_minor as string);
        const amountMismatch =
          parsed.amountMinor !== undefined && parsed.amountMinor !== paymentAmountMinor;
        const currencyMismatch =
          parsed.currency !== undefined && parsed.currency !== (payment.currency as string);

        if (amountMismatch || currencyMismatch) {
          const mismatchMsg = `Callback mismatch for ${payment.reference as string}: expected ${paymentAmountMinor} ${payment.currency as string}, got ${parsed.amountMinor ?? '?'} ${parsed.currency ?? payment.currency}`;
          await client.query(
            `UPDATE provider_callbacks SET processed_at = now(), processing_error = $1 WHERE id = $2`,
            [mismatchMsg, callbackId],
          );

          const assessRes = await client.query(
            `INSERT INTO risk_assessments
               (subject_type, subject_id, organization_id, score, decision, signals)
             VALUES ('payment', $1, $2, 95, 'review', $3::jsonb)
             RETURNING id`,
            [
              payment.id,
              payment.organization_id,
              JSON.stringify([{ rule: 'callback_mismatch', weight: 95, detail: mismatchMsg }]),
            ],
          );
          await client.query(`INSERT INTO review_cases (assessment_id) VALUES ($1)`, [
            assessRes.rows[0]!.id,
          ]);
          await client.query(
            `INSERT INTO notifications (organization_id, channel, destination, template, variables)
             VALUES ($1, 'email', 'ops@sika.gh', 'ops_callback_mismatch', $2::jsonb)`,
            [
              payment.organization_id,
              JSON.stringify({
                paymentReference: payment.reference,
                callbackId,
                error: mismatchMsg,
              }),
            ],
          );
          return;
        }

        const wasExpired = payment.status === 'expired';
        if (payment.status !== 'succeeded') {
          await client.query(`UPDATE payments SET status = 'succeeded' WHERE id = $1`, [payment.id]);
          await client.query(
            `UPDATE payment_attempts SET status = 'succeeded', completed_at = COALESCE(completed_at, now()) WHERE id = $1`,
            [attempt.id],
          );
        }

        // Post ONE balanced journal (idempotent by payment:<id>:capture)
        const amountMinor = toMinorUnits(payment.amount_minor as string);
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
          // Alert Control whenever a late success callback arrives after expiry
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

          // If the associated payment link or order is closed, auto-refund the captured amount
          let orderClosed = Boolean((payment.metadata as Record<string, unknown> | null)?.orderClosed);
          if (!orderClosed && payment.payment_link_id) {
            const linkRes = await client.query<{ active: boolean; expires_at: string | null }>(
              `SELECT active, expires_at FROM payment_links WHERE id = $1`,
              [payment.payment_link_id],
            );
            const link = linkRes.rows[0];
            if (link && (!link.active || (link.expires_at && new Date(link.expires_at).getTime() <= Date.now()))) {
              orderClosed = true;
            }
          }

          if (orderClosed) {
            const refundRef = generateReference('RF');
            const refRes = await client.query<{ id: string }>(
              `INSERT INTO refunds (reference, payment_id, amount_minor, currency, reason, status)
               VALUES ($1, $2, $3, $4, 'late_success_closed_order', 'succeeded')
               RETURNING id`,
              [refundRef, payment.id, amountMinor.toString(), currency],
            );
            const refundId = refRes.rows[0]!.id;
            const refundLines: Array<{ accountId: string; direction: 'debit' | 'credit'; amountMinor: bigint }> = [
              { accountId: merchantPending.id, direction: 'debit', amountMinor: netMinor },
              { accountId: clearing.id, direction: 'credit', amountMinor },
            ];
            if (feeMinor > 0n) {
              refundLines.push({ accountId: platformFees.id, direction: 'debit', amountMinor: feeMinor });
            }
            await this.ledger.postJournal(client, {
              type: 'refund',
              description: `Auto-refund closed order ${payment.reference as string}`,
              currency,
              livemode,
              sourceType: 'refund',
              sourceId: refundId,
              idempotencyKey: `refund:${refundId}:auto`,
              lines: refundLines,
            });
          }
        }

        if (payment.status !== 'succeeded') {
          await this.emitEvent(client, {
            organizationId: payment.organization_id as string,
            livemode,
            type: 'payment.succeeded',
            entityType: 'payment',
            entityId: payment.id as string,
            payload: {
              id: payment.id,
              reference: payment.reference,
              amountMinor: String(payment.amount_minor),
              feeMinor: String(payment.fee_minor),
              netMinor: String(payment.net_minor),
              currency,
              rail: payment.rail,
            },
          });
        }
      } else {
        if (['initiated', 'requires_action', 'pending'].includes(payment.status as string)) {
          await client.query(
            `UPDATE payments SET status = 'failed', failure_code = $1, failure_message = $2 WHERE id = $3`,
            [parsed.failureCode ?? 'provider_failed', parsed.failureMessage ?? 'Payment failed', payment.id],
          );
          await client.query(
            `UPDATE payment_attempts SET status = 'failed', completed_at = COALESCE(completed_at, now()) WHERE id = $1`,
            [attempt.id],
          );
          await this.emitEvent(client, {
            organizationId: payment.organization_id as string,
            livemode: payment.livemode as boolean,
            type: 'payment.failed',
            entityType: 'payment',
            entityId: payment.id as string,
            payload: {
              id: payment.id,
              reference: payment.reference,
              amountMinor: String(payment.amount_minor),
              currency: payment.currency,
              rail: payment.rail,
              failureCode: parsed.failureCode ?? 'provider_failed',
            },
          });
        }
      }

      await client.query(`UPDATE provider_callbacks SET processed_at = now() WHERE id = $1`, [
        callbackId,
      ]);
    });
  }

  /**
   * Expires payments whose USSD/action prompt timed out.
   */
  async expireTimedOutPayments(): Promise<number> {
    return withTransaction(this.pool, async (client) => {
      const res = await client.query(
        `UPDATE payments
         SET status = 'expired', failure_code = 'pin_timeout', failure_message = 'Customer prompt expired'
         WHERE status IN ('initiated', 'requires_action', 'pending')
           AND expires_at IS NOT NULL
           AND expires_at <= now()
         RETURNING id, organization_id, livemode, reference, amount_minor, currency, rail`,
      );
      if (res.rowCount && res.rowCount > 0) {
        const ids = res.rows.map((r) => r.id as string);
        await client.query(
          `UPDATE payment_attempts
           SET status = 'timeout', completed_at = COALESCE(completed_at, now())
           WHERE payment_id = ANY($1::uuid[]) AND status IN ('sent', 'pending')`,
          [ids],
        );
        for (const p of res.rows) {
          await this.emitEvent(client, {
            organizationId: p.organization_id as string,
            livemode: p.livemode as boolean,
            type: 'payment.expired',
            entityType: 'payment',
            entityId: p.id as string,
            payload: {
              id: p.id,
              reference: p.reference,
              amountMinor: String(p.amount_minor),
              currency: p.currency,
              rail: p.rail,
            },
          });
        }
      }
      return res.rowCount ?? 0;
    });
  }

  private async emitEvent(
    client: pg.PoolClient,
    params: {
      organizationId: string;
      livemode: boolean;
      type: string;
      entityType: string;
      entityId: string;
      payload: Record<string, unknown>;
    },
  ): Promise<void> {
    const evRes = await client.query(
      `INSERT INTO events (organization_id, livemode, type, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       RETURNING id`,
      [
        params.organizationId,
        params.livemode,
        params.type,
        params.entityType,
        params.entityId,
        JSON.stringify(params.payload),
      ],
    );
    const eventId = evRes.rows[0]!.id as string;

    await client.query(
      `INSERT INTO webhook_deliveries (event_id, endpoint_id, status, next_attempt_at)
       SELECT $1, we.id, 'pending', now()
       FROM webhook_endpoints we
       WHERE we.organization_id = $2
         AND we.livemode = $3
         AND we.enabled = true
         AND ('*' = ANY(we.event_types) OR $4 = ANY(we.event_types))
       ON CONFLICT (event_id, endpoint_id) DO NOTHING`,
      [eventId, params.organizationId, params.livemode, params.type],
    );
  }

  private async evaluateRisk(
    ctx: ApiContext,
    input: { amountMinor: bigint; payerPhoneE164: string | null; ip?: string },
  ) {
    let score = 0;
    const signals: Array<{ rule: string; weight: number; detail: string }> = [];

    if (input.payerPhoneE164) {
      const phoneHash = hashForLookup(input.payerPhoneE164, this.config.hashPepper);
      const bl = await this.pool.query(
        `SELECT 1 FROM sika.blocklist_entries
         WHERE kind = 'phone' AND value_hash = $1 AND (expires_at IS NULL OR expires_at > now())`,
        [phoneHash],
      );
      if (bl.rowCount && bl.rowCount > 0) {
        score += 90;
        signals.push({ rule: 'blocklist_match', weight: 90, detail: 'Phone on blocklist' });
      }

      const vKey = `risk:vel:phone:${phoneHash}`;
      const cnt = await this.redis.incr(vKey);
      if (cnt === 1) await this.redis.expire(vKey, 300);
      if (cnt > 5) {
        score += 35;
        signals.push({ rule: 'velocity_phone_5m', weight: 35, detail: `${cnt} attempts in 5m` });
      }
    }

    if (input.ip) {
      const ipKey = `risk:vel:ip:${input.ip}`;
      const cnt = await this.redis.incr(ipKey);
      if (cnt === 1) await this.redis.expire(ipKey, 300);
      if (cnt > 15) {
        score += 25;
        signals.push({ rule: 'velocity_ip_5m', weight: 25, detail: `${cnt} attempts in 5m` });
      }
    }

    if (input.amountMinor > 5000000n) {
      score += 15;
      signals.push({ rule: 'high_amount', weight: 15, detail: 'Amount > 50,000 GHS' });
    }

    const cappedScore = Math.min(100, score);
    const threshRes = await this.pool.query(
      `SELECT review_at, block_at FROM sika.risk_thresholds WHERE applies_to = 'payment'`,
    );
    const reviewAt = threshRes.rowCount ? Number(threshRes.rows[0]!.review_at) : 55;
    const blockAt = threshRes.rowCount ? Number(threshRes.rows[0]!.block_at) : 85;

    const decision =
      cappedScore >= blockAt ? 'block' : cappedScore >= reviewAt ? 'review' : 'approve';

    return { score: cappedScore, decision, signals, organizationId: ctx.organizationId };
  }

  private mapPayment(row: Record<string, unknown>) {
    return {
      id: row.id as string,
      reference: row.reference as string,
      organizationId: row.organization_id as string,
      livemode: row.livemode as boolean,
      merchantReference: (row.merchant_reference as string | null) ?? null,
      amountMinor: String(row.amount_minor),
      feeMinor: String(row.fee_minor),
      netMinor: String(row.net_minor),
      refundedMinor: String(row.refunded_minor),
      currency: row.currency as string,
      rail: row.rail as string,
      status: row.status as string,
      failureCode: (row.failure_code as string | null) ?? null,
      failureMessage: (row.failure_message as string | null) ?? null,
      payerPhoneE164: (row.payer_phone_e164 as string | null) ?? null,
      payerNameResolved: (row.payer_name_resolved as string | null) ?? null,
      routingDecision: (row.routing_decision as Record<string, unknown> | null) ?? null,
      expiresAt: row.expires_at,
      succeededAt: row.succeeded_at,
      createdAt: row.created_at,
    };
  }

  private async processTransferCallbackInTx(
    client: pg.PoolClient,
    parsed: {
      providerReference: string;
      status: 'succeeded' | 'failed';
      amountMinor?: bigint;
      currency?: string;
      failureMessage?: string;
    },
    callbackId: string,
  ): Promise<boolean> {
    const tRes = await client.query(
      `SELECT * FROM sika.transfers WHERE provider_reference = $1 FOR UPDATE`,
      [parsed.providerReference],
    );
    if (tRes.rowCount === 0) return false;

    const transfer = tRes.rows[0]!;
    if (transfer.status === 'succeeded' || transfer.status === 'failed') {
      await client.query(`UPDATE sika.provider_callbacks SET processed_at = now() WHERE id = $1`, [
        callbackId,
      ]);
      return true;
    }

    const amountMinor = toMinorUnits(transfer.amount_minor as string);
    const currency = transfer.currency as CurrencyCode;

    if (transfer.kind === 'topup') {
      const wRes = await client.query(`SELECT * FROM sika.wallets WHERE id = $1`, [
        transfer.to_wallet_id,
      ]);
      const wallet = wRes.rows[0]!;
      const livemode = Boolean(wallet.livemode);

      if (parsed.status === 'succeeded') {
        const amountMismatch = parsed.amountMinor !== undefined && parsed.amountMinor !== amountMinor;
        const currencyMismatch =
          parsed.currency !== undefined && parsed.currency !== currency;
        if (amountMismatch || currencyMismatch) {
          const mismatchMsg = `Top-up callback mismatch for ${transfer.reference as string}: expected ${amountMinor} ${currency}, got ${parsed.amountMinor ?? '?'} ${parsed.currency ?? currency}`;
          await client.query(
            `UPDATE sika.provider_callbacks SET processed_at = now(), processing_error = $1 WHERE id = $2`,
            [mismatchMsg, callbackId],
          );
          const assessRes = await client.query(
            `INSERT INTO sika.risk_assessments (subject_type, subject_id, score, decision, signals)
             VALUES ('transfer', $1, 95, 'review', $2::jsonb) RETURNING id`,
            [
              transfer.id,
              JSON.stringify([{ rule: 'topup_callback_mismatch', weight: 95, detail: mismatchMsg }]),
            ],
          );
          await client.query(`INSERT INTO sika.review_cases (assessment_id) VALUES ($1)`, [
            assessRes.rows[0]!.id,
          ]);
          return true;
        }

        const clearingAcct = await this.ledger.ensureAccount(client, {
          ownerType: 'provider',
          ownerId: null,
          purpose: 'provider_clearing',
          currency,
          livemode,
          normalBalance: 'debit',
          allowNegative: true,
          name: `Provider clearing (${livemode ? 'live' : 'test'} ${currency})`,
        });

        await this.ledger.postJournal(client, {
          type: 'wallet_topup',
          description: `Wallet top-up ${transfer.reference as string}`,
          currency,
          livemode,
          sourceType: 'transfer',
          sourceId: transfer.id as string,
          idempotencyKey: `transfer:${transfer.id as string}:topup`,
          lines: [
            { accountId: clearingAcct.id, direction: 'debit', amountMinor },
            { accountId: wallet.ledger_account_id as string, direction: 'credit', amountMinor },
          ],
        });

        await client.query(
          `UPDATE sika.transfers SET status = 'succeeded', completed_at = now() WHERE id = $1`,
          [transfer.id],
        );
      } else {
        await client.query(
          `UPDATE sika.transfers SET status = 'failed', completed_at = now() WHERE id = $1`,
          [transfer.id],
        );
        const userRow = await client.query(`SELECT phone_e164 FROM sika.users WHERE id = $1`, [
          transfer.initiated_by,
        ]);
        await client.query(
          `INSERT INTO sika.notifications (user_id, channel, destination, template, variables)
           VALUES ($1, 'sms', $2, 'topup_failed', $3::jsonb)`,
          [
            transfer.initiated_by,
            (userRow.rows[0]?.phone_e164 as string | undefined) ?? '',
            JSON.stringify({
              reference: transfer.reference,
              amountMinor: amountMinor.toString(),
              reason: parsed.failureMessage ?? 'Top-up failed at provider',
            }),
          ],
        );
      }

      await client.query(`UPDATE sika.provider_callbacks SET processed_at = now() WHERE id = $1`, [
        callbackId,
      ]);
      return true;
    }

    // Disbursement callbacks (to_external_momo, withdrawal)
    if (transfer.kind === 'to_external_momo' || transfer.kind === 'withdrawal') {
      const wRes = await client.query(`SELECT * FROM sika.wallets WHERE id = $1`, [
        transfer.from_wallet_id,
      ]);
      const wallet = wRes.rows[0]!;
      const livemode = Boolean(wallet.livemode);
      const userId = wallet.user_id as string;

      const walletClearingAcct = await this.ledger.ensureAccount(client, {
        ownerType: 'wallet',
        ownerId: userId,
        purpose: 'payout_clearing',
        currency,
        livemode,
        normalBalance: 'credit',
        allowNegative: false,
        name: `Wallet ${userId} (${livemode ? 'live' : 'test'} payout_clearing)`,
      });

      if (parsed.status === 'succeeded') {
        const poolAcct = await this.ledger.ensureAccount(client, {
          ownerType: 'platform',
          ownerId: null,
          purpose: 'pool',
          currency,
          livemode,
          normalBalance: 'debit',
          allowNegative: true,
          name: `Platform pool (${livemode ? 'live' : 'test'} ${currency})`,
        });

        await this.ledger.postJournal(client, {
          type: transfer.kind === 'withdrawal' ? 'wallet_withdrawal' : 'payout',
          description: `Disbursement confirmed ${transfer.reference as string} (payout_clearing -> pool)`,
          currency,
          livemode,
          sourceType: 'transfer',
          sourceId: transfer.id as string,
          idempotencyKey: `transfer:${transfer.id as string}:confirmed`,
          lines: [
            { accountId: walletClearingAcct.id, direction: 'debit', amountMinor },
            { accountId: poolAcct.id, direction: 'credit', amountMinor },
          ],
        });

        await client.query(
          `UPDATE sika.transfers SET status = 'succeeded', completed_at = now() WHERE id = $1`,
          [transfer.id],
        );
      } else {
        const origRes = await client.query(
          `SELECT id FROM sika.ledger_transactions WHERE idempotency_key = $1`,
          [`transfer:${transfer.id as string}:send`],
        );
        await this.ledger.postJournal(client, {
          type: 'adjustment',
          description: `Reversal of failed disbursement ${transfer.reference as string}`,
          currency,
          livemode,
          sourceType: 'transfer',
          sourceId: transfer.id as string,
          idempotencyKey: `transfer:${transfer.id as string}:reversal`,
          reversesId: (origRes.rows[0]?.id as string | undefined) ?? null,
          lines: [
            { accountId: walletClearingAcct.id, direction: 'debit', amountMinor },
            { accountId: wallet.ledger_account_id as string, direction: 'credit', amountMinor },
          ],
        });

        await client.query(
          `UPDATE sika.transfers SET status = 'failed', completed_at = now() WHERE id = $1`,
          [transfer.id],
        );
        const userRow = await client.query(`SELECT phone_e164 FROM sika.users WHERE id = $1`, [
          userId,
        ]);
        await client.query(
          `INSERT INTO sika.notifications (user_id, channel, destination, template, variables)
           VALUES ($1, 'sms', $2, $3, $4::jsonb)`,
          [
            userId,
            (userRow.rows[0]?.phone_e164 as string | undefined) ?? '',
            transfer.kind === 'withdrawal' ? 'withdrawal_failed' : 'transfer_failed',
            JSON.stringify({
              reference: transfer.reference,
              amountMinor: amountMinor.toString(),
              reason: parsed.failureMessage ?? 'Disbursement failed at provider',
            }),
          ],
        );
      }

      await client.query(`UPDATE sika.provider_callbacks SET processed_at = now() WHERE id = $1`, [
        callbackId,
      ]);
      return true;
    }

    return false;
  }
}
