import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type pg from 'pg';
import { LedgerService, withTransaction } from '@sika/ledger';
import { normalizeGhanaPhone, toMinorUnits, type CurrencyCode } from '@sika/shared';
import { OtpDispatcher } from '../auth/otp.dispatcher.js';
import { PG_POOL } from '../database/database.module.js';

@Injectable()
export class OpsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(OtpDispatcher) private readonly otpDispatcher: OtpDispatcher,
  ) {}

  private async logAudit(
    client: pg.PoolClient,
    params: {
      actorId: string;
      organizationId?: string | null;
      action: string;
      entityType: string;
      entityId?: string | null;
      before?: unknown;
      after?: unknown;
      ip?: string | null;
      userAgent?: string | null;
    },
  ) {
    await client.query(
      `INSERT INTO sika.audit_logs
         (actor_type, actor_id, organization_id, action, entity_type, entity_id, before, after, ip, user_agent)
       VALUES ('user', $1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::inet, $9)`,
      [
        params.actorId,
        params.organizationId ?? null,
        params.action,
        params.entityType,
        params.entityId,
        params.before !== undefined ? JSON.stringify(params.before) : null,
        params.after !== undefined ? JSON.stringify(params.after) : null,
        params.ip ?? null,
        params.userAgent ?? null,
      ],
    );
  }

  async getProviderHealth() {
    const res = await this.pool.query(
      `SELECT p.id,
              p.code,
              p.name,
              p.kind,
              p.active,
              COUNT(pa.id) FILTER (WHERE pa.sent_at >= now() - interval '24 hours')::int AS attempts_24h,
              COUNT(pa.id) FILTER (WHERE pa.status = 'succeeded' AND pa.sent_at >= now() - interval '24 hours')::int AS succeeded_24h,
              COUNT(pa.id) FILTER (WHERE pa.status = 'failed' AND pa.sent_at >= now() - interval '24 hours')::int AS failed_24h
       FROM sika.providers p
       LEFT JOIN sika.payment_attempts pa ON pa.provider_id = p.id
       GROUP BY p.id
       ORDER BY p.code`,
    );
    return res.rows;
  }

  async listRoutingRules() {
    const res = await this.pool.query(
      `SELECT rr.id,
              rr.rail,
              rr.provider_id,
              p.code AS provider_code,
              p.name AS provider_name,
              rr.mode,
              rr.priority,
              rr.traffic_percent,
              rr.livemode,
              rr.active,
              rr.updated_at
       FROM sika.routing_rules rr
       JOIN sika.providers p ON p.id = rr.provider_id
       ORDER BY rr.livemode DESC, rr.rail, rr.priority ASC`,
    );
    return res.rows;
  }

  async updateRoutingRule(
    ruleId: string,
    actorId: string,
    patch: { priority?: number; trafficPercent?: number; active?: boolean },
    ip?: string | null,
    userAgent?: string | null,
  ) {
    if (
      patch.trafficPercent !== undefined &&
      (patch.trafficPercent < 0 || patch.trafficPercent > 100)
    ) {
      throw new BadRequestException('trafficPercent must be between 0 and 100');
    }

    return withTransaction(this.pool, async (client) => {
      const existing = await client.query(
        `SELECT * FROM sika.routing_rules WHERE id = $1 FOR UPDATE`,
        [ruleId],
      );
      if (existing.rowCount === 0) {
        throw new NotFoundException('Routing rule not found');
      }
      const before = existing.rows[0]!;

      const updated = await client.query(
        `UPDATE sika.routing_rules
         SET priority = COALESCE($1, priority),
             traffic_percent = COALESCE($2, traffic_percent),
             active = COALESCE($3, active),
             changed_by = $4,
             updated_at = now()
         WHERE id = $5
         RETURNING *`,
        [
          patch.priority ?? null,
          patch.trafficPercent ?? null,
          patch.active ?? null,
          actorId,
          ruleId,
        ],
      );
      const after = updated.rows[0]!;

      await this.logAudit(client, {
        actorId,
        action: 'routing_rule.updated',
        entityType: 'routing_rule',
        entityId: ruleId,
        before: {
          priority: before.priority,
          traffic_percent: before.traffic_percent,
          active: before.active,
        },
        after: {
          priority: after.priority,
          traffic_percent: after.traffic_percent,
          active: after.active,
        },
        ip,
        userAgent,
      });

      return after;
    });
  }

  async listReviewCases(status = 'open') {
    const res = await this.pool.query(
      `SELECT rc.id,
              rc.status,
              rc.decision_note,
              rc.opened_at,
              rc.decided_at,
              ra.score,
              ra.decision AS risk_decision,
              ra.signals,
              ra.subject_type,
              ra.subject_id
       FROM sika.review_cases rc
       JOIN sika.risk_assessments ra ON ra.id = rc.assessment_id
       WHERE ($1::text = 'all' OR rc.status::text = $1::text)
       ORDER BY rc.opened_at DESC
       LIMIT 100`,
      [status],
    );
    return res.rows;
  }

  async decideReviewCase(
    caseId: string,
    actorId: string,
    decision: 'approved' | 'blocked' | 'escalated',
    note: string | undefined,
    ip?: string | null,
    userAgent?: string | null,
  ) {
    if (!['approved', 'blocked', 'escalated'].includes(decision)) {
      throw new BadRequestException('decision must be approved, blocked, or escalated');
    }

    return withTransaction(this.pool, async (client) => {
      const existing = await client.query(
        `SELECT * FROM sika.review_cases WHERE id = $1 FOR UPDATE`,
        [caseId],
      );
      if (existing.rowCount === 0) {
        throw new NotFoundException('Review case not found');
      }
      const before = existing.rows[0]!;
      if (before.status !== 'open' && before.status !== 'escalated') {
        throw new ConflictException(`Review case already ${before.status as string}`);
      }

      const updated = await client.query(
        `UPDATE sika.review_cases
         SET status = $1::sika.case_status,
             decided_by = $2,
             decision_note = $3,
             decided_at = now()
         WHERE id = $4
         RETURNING *`,
        [decision, actorId, note ?? null, caseId],
      );

      await this.logAudit(client, {
        actorId,
        action: `review_case.${decision}`,
        entityType: 'review_case',
        entityId: caseId,
        before: { status: before.status },
        after: { status: decision, note: note ?? null },
        ip,
        userAgent,
      });

      return updated.rows[0]!;
    });
  }

  async listReconRuns() {
    const res = await this.pool.query(
      `SELECT rr.*, p.code AS provider_code, p.name AS provider_name
       FROM sika.reconciliation_runs rr
       LEFT JOIN sika.providers p ON p.id = rr.provider_id
       ORDER BY rr.started_at DESC
       LIMIT 50`,
    );
    return res.rows;
  }

  async getReconItems(runId: string) {
    const res = await this.pool.query(
      `SELECT ri.*,
              psl.provider_reference,
              psl.currency,
              pa.payment_id
       FROM sika.reconciliation_items ri
       LEFT JOIN sika.provider_statement_lines psl ON psl.id = ri.statement_line_id
       LEFT JOIN sika.payment_attempts pa ON pa.id = ri.payment_attempt_id
       WHERE ri.run_id = $1
       ORDER BY ri.id ASC`,
      [runId],
    );
    return res.rows;
  }

  async runReconciliation(
    actorId: string,
    input: {
      providerCode: string;
      kind?: 'intraday' | 'end_of_day';
      periodStart: string;
      periodEnd: string;
      livemode?: boolean;
      lines: Array<{
        providerReference: string;
        amountMinor: number | string;
        feeMinor?: number | string;
        currency?: string;
        status?: string;
        occurredAt?: string;
      }>;
    },
    ip?: string | null,
    userAgent?: string | null,
  ) {
    const kind = input.kind ?? 'end_of_day';
    const livemode = input.livemode ?? true;
    const sha = createHash('sha256')
      .update(JSON.stringify({ provider: input.providerCode, p0: input.periodStart, p1: input.periodEnd, lines: input.lines }))
      .digest('hex');

    return withTransaction(this.pool, async (client) => {
      const provRes = await client.query(
        `SELECT id FROM sika.providers WHERE code = $1`,
        [input.providerCode],
      );
      if (provRes.rowCount === 0) {
        throw new NotFoundException(`Unknown provider ${input.providerCode}`);
      }
      const providerId = provRes.rows[0]!.id as string;

      const stmtRes = await client.query(
        `INSERT INTO sika.provider_statements (provider_id, period_start, period_end, sha256, line_count)
         VALUES ($1, $2::timestamptz, $3::timestamptz, $4, $5)
         ON CONFLICT (provider_id, sha256) DO NOTHING
         RETURNING id`,
        [providerId, input.periodStart, input.periodEnd, sha, input.lines.length],
      );
      if (stmtRes.rowCount === 0) {
        throw new ConflictException('Statement with identical SHA-256 already imported');
      }
      const statementId = stmtRes.rows[0]!.id as string;

      const runRes = await client.query(
        `INSERT INTO sika.reconciliation_runs (kind, provider_id, period_start, period_end)
         VALUES ($1, $2, $3::timestamptz, $4::timestamptz)
         RETURNING id`,
        [kind, providerId, input.periodStart, input.periodEnd],
      );
      const runId = runRes.rows[0]!.id as string;

      let matchedCount = 0;
      let exceptionCount = 0;
      const seenAttemptIds = new Set<string>();
      const seenStatementRefs = new Set<string>();

      for (const line of input.lines) {
        const extMinor = toMinorUnits(line.amountMinor);
        const feeMinor = line.feeMinor !== undefined ? toMinorUnits(line.feeMinor) : 0n;
        const currency = (line.currency ?? 'GHS').toUpperCase();
        const occurredAt = line.occurredAt ?? input.periodEnd;

        const pslRes = await client.query(
          `INSERT INTO sika.provider_statement_lines
             (statement_id, provider_reference, amount_minor, fee_minor, currency, status, occurred_at, raw)
           VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::jsonb)
           RETURNING id`,
          [
            statementId,
            line.providerReference,
            extMinor.toString(),
            feeMinor.toString(),
            currency,
            line.status ?? 'succeeded',
            occurredAt,
            JSON.stringify(line),
          ],
        );
        const lineId = pslRes.rows[0]!.id as string;

        if (seenStatementRefs.has(line.providerReference)) {
          exceptionCount += 1;
          await client.query(
            `INSERT INTO sika.reconciliation_items
               (run_id, statement_line_id, match, external_amount_minor)
             VALUES ($1, $2, 'duplicate', $3)`,
            [runId, lineId, extMinor.toString()],
          );
          continue;
        }
        seenStatementRefs.add(line.providerReference);

        const paRes = await client.query(
          `SELECT pa.id AS attempt_id, p.amount_minor, p.currency, p.status
           FROM sika.payment_attempts pa
           JOIN sika.payments p ON p.id = pa.payment_id
           WHERE pa.provider_id = $1
             AND pa.provider_reference = $2
             AND p.livemode = $3
           LIMIT 1`,
          [providerId, line.providerReference, livemode],
        );

        if (paRes.rowCount === 0) {
          exceptionCount += 1;
          await client.query(
            `INSERT INTO sika.reconciliation_items
               (run_id, statement_line_id, match, external_amount_minor)
             VALUES ($1, $2, 'missing_internal', $3)`,
            [runId, lineId, extMinor.toString()],
          );
          continue;
        }

        const pa = paRes.rows[0]!;
        const attemptId = pa.attempt_id as string;
        seenAttemptIds.add(attemptId);
        const intMinor = toMinorUnits(pa.amount_minor as string);

        if (pa.status !== 'succeeded') {
          exceptionCount += 1;
          await client.query(
            `INSERT INTO sika.reconciliation_items
               (run_id, statement_line_id, payment_attempt_id, match, internal_amount_minor, external_amount_minor)
             VALUES ($1, $2, $3, 'status_mismatch', $4, $5)`,
            [runId, lineId, attemptId, intMinor.toString(), extMinor.toString()],
          );
        } else if (intMinor !== extMinor || pa.currency !== currency) {
          exceptionCount += 1;
          await client.query(
            `INSERT INTO sika.reconciliation_items
               (run_id, statement_line_id, payment_attempt_id, match, internal_amount_minor, external_amount_minor)
             VALUES ($1, $2, $3, 'amount_mismatch', $4, $5)`,
            [runId, lineId, attemptId, intMinor.toString(), extMinor.toString()],
          );
        } else {
          matchedCount += 1;
          await client.query(
            `INSERT INTO sika.reconciliation_items
               (run_id, statement_line_id, payment_attempt_id, match, internal_amount_minor, external_amount_minor, resolution, resolved_at)
             VALUES ($1, $2, $3, 'matched', $4, $5, 'auto', now())`,
            [runId, lineId, attemptId, intMinor.toString(), extMinor.toString()],
          );
        }
      }

      // Check internal succeeded attempts in window missing from statement
      const missingExtRes = await client.query(
        `SELECT pa.id AS attempt_id, p.amount_minor
         FROM sika.payment_attempts pa
         JOIN sika.payments p ON p.id = pa.payment_id
         WHERE pa.provider_id = $1
           AND p.livemode = $2
           AND p.status = 'succeeded'
           AND p.succeeded_at >= $3::timestamptz
           AND p.succeeded_at <= $4::timestamptz`,
        [providerId, livemode, input.periodStart, input.periodEnd],
      );

      for (const row of missingExtRes.rows) {
        const attemptId = row.attempt_id as string;
        if (seenAttemptIds.has(attemptId)) continue;
        exceptionCount += 1;
        await client.query(
          `INSERT INTO sika.reconciliation_items
             (run_id, payment_attempt_id, match, internal_amount_minor)
           VALUES ($1, $2, 'missing_external', $3)`,
          [runId, attemptId, toMinorUnits(row.amount_minor as string).toString()],
        );
      }

      const finalRun = await client.query(
        `UPDATE sika.reconciliation_runs
         SET matched_count = $1,
             exception_count = $2,
             finished_at = now()
         WHERE id = $3
         RETURNING *`,
        [matchedCount, exceptionCount, runId],
      );

      await this.logAudit(client, {
        actorId,
        action: 'reconciliation.run_completed',
        entityType: 'reconciliation_run',
        entityId: runId,
        after: { matchedCount, exceptionCount, lineCount: input.lines.length },
        ip,
        userAgent,
      });

      return finalRun.rows[0]!;
    });
  }

  async resolveReconItem(
    itemId: string,
    actorId: string,
    resolution: 'manual_fixed' | 'written_off' | 'escalated',
    note: string | undefined,
    ip?: string | null,
    userAgent?: string | null,
  ) {
    if (!['manual_fixed', 'written_off', 'escalated'].includes(resolution)) {
      throw new BadRequestException('resolution must be manual_fixed, written_off, or escalated');
    }

    return withTransaction(this.pool, async (client) => {
      const existing = await client.query(
        `SELECT * FROM sika.reconciliation_items WHERE id = $1 FOR UPDATE`,
        [itemId],
      );
      if (existing.rowCount === 0) {
        throw new NotFoundException('Reconciliation item not found');
      }
      const before = existing.rows[0]!;

      const updated = await client.query(
        `UPDATE sika.reconciliation_items
         SET resolution = $1::sika.recon_resolution,
             resolved_by = $2,
             resolution_note = $3,
             resolved_at = now()
         WHERE id = $4
         RETURNING *`,
        [resolution, actorId, note ?? null, itemId],
      );

      await this.logAudit(client, {
        actorId,
        action: 'reconciliation_item.resolved',
        entityType: 'reconciliation_item',
        entityId: null,
        before: { itemId, resolution: before.resolution },
        after: { itemId, resolution, note: note ?? null },
        ip,
        userAgent,
      });

      return updated.rows[0]!;
    });
  }

  async listSettlementsAndPayouts() {
    const [batches, payouts] = await Promise.all([
      this.pool.query(
        `SELECT sb.*, o.display_name AS organization_name, o.public_id AS organization_public_id
         FROM sika.settlement_batches sb
         JOIN sika.organizations o ON o.id = sb.organization_id
         ORDER BY sb.created_at DESC
         LIMIT 50`,
      ),
      this.pool.query(
        `SELECT p.*, o.display_name AS organization_name, o.public_id AS organization_public_id
         FROM sika.payouts p
         JOIN sika.organizations o ON o.id = p.organization_id
         ORDER BY p.created_at DESC
         LIMIT 50`,
      ),
    ]);
    return { batches: batches.rows, payouts: payouts.rows };
  }

  async runSettlementBatch(
    actorId: string,
    input: {
      organizationId: string;
      currency?: CurrencyCode;
      livemode?: boolean;
      periodStart: string;
      periodEnd: string;
    },
    ip?: string | null,
    userAgent?: string | null,
  ) {
    const currency: CurrencyCode = input.currency ?? 'GHS';
    const livemode = input.livemode ?? true;

    return withTransaction(this.pool, async (client) => {
      const orgRes = await client.query(
        `SELECT id, went_live_at FROM sika.organizations WHERE id = $1`,
        [input.organizationId],
      );
      if (orgRes.rowCount === 0) {
        throw new NotFoundException('Organization not found');
      }
      const holdDays = Number(process.env.NEW_MERCHANT_HOLD_DAYS ?? 1);
      const wentLiveAt = orgRes.rows[0]!.went_live_at as Date | null;
      const isNewMerchant =
        !wentLiveAt || wentLiveAt.getTime() > Date.now() - holdDays * 24 * 60 * 60 * 1000;

      // Only select payments not yet assigned to a settlement batch (idempotent: running twice never settles twice)
      const unsettled = await client.query(
        `SELECT id, amount_minor, fee_minor, net_minor
         FROM sika.payments
         WHERE organization_id = $1
           AND currency = $2
           AND livemode = $3
           AND status = 'succeeded'
           AND settled_in_batch_id IS NULL
           AND succeeded_at >= $4::timestamptz
           AND succeeded_at <= $5::timestamptz
         FOR UPDATE`,
        [input.organizationId, currency, livemode, input.periodStart, input.periodEnd],
      );

      if (unsettled.rowCount === 0) {
        return { settled: false, reason: 'no_unsettled_payments' };
      }

      let grossMinor = 0n;
      let feesMinor = 0n;
      let netMinor = 0n;
      const paymentIds: string[] = [];
      for (const row of unsettled.rows) {
        grossMinor += toMinorUnits(row.amount_minor as string);
        feesMinor += toMinorUnits(row.fee_minor as string);
        netMinor += toMinorUnits(row.net_minor as string);
        paymentIds.push(row.id as string);
      }

      const pendingAcct = await this.ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: input.organizationId,
        purpose: 'pending',
        currency,
        livemode,
        normalBalance: 'credit',
        allowNegative: false,
        name: `Org ${input.organizationId} (${livemode ? 'live' : 'test'} pending)`,
      });
      const availableAcct = await this.ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: input.organizationId,
        purpose: 'available',
        currency,
        livemode,
        normalBalance: 'credit',
        allowNegative: false,
        name: `Org ${input.organizationId} (${livemode ? 'live' : 'test'} available)`,
      });

      const batchStatus = isNewMerchant ? 'held' : 'paid';
      const holdReason = isNewMerchant ? `New merchant ${holdDays}-day reserve hold` : null;

      const batchRes = await client.query(
        `INSERT INTO sika.settlement_batches
           (organization_id, currency, period_start, period_end, gross_minor, fees_minor, net_minor, status, hold_reason)
         VALUES ($1, $2, $3::timestamptz, $4::timestamptz, $5, $6, $7, $8::sika.settlement_status, $9)
         RETURNING *`,
        [
          input.organizationId,
          currency,
          input.periodStart,
          input.periodEnd,
          grossMinor.toString(),
          feesMinor.toString(),
          netMinor.toString(),
          batchStatus,
          holdReason,
        ],
      );
      const batch = batchRes.rows[0]!;

      await client.query(
        `UPDATE sika.payments SET settled_in_batch_id = $1 WHERE id = ANY($2::uuid[])`,
        [batch.id, paymentIds],
      );

      if (!isNewMerchant && netMinor > 0n) {
        await this.ledger.postJournal(client, {
          type: 'settlement',
          description: `Settlement batch ${batch.id as string}`,
          currency,
          livemode,
          sourceType: 'settlement_batch',
          sourceId: batch.id as string,
          idempotencyKey: `settlement:${batch.id as string}:release`,
          lines: [
            { accountId: pendingAcct.id, direction: 'debit', amountMinor: netMinor },
            { accountId: availableAcct.id, direction: 'credit', amountMinor: netMinor },
          ],
        });
      }

      await this.logAudit(client, {
        actorId,
        organizationId: input.organizationId,
        action: isNewMerchant ? 'settlement_batch.held' : 'settlement_batch.released',
        entityType: 'settlement_batch',
        entityId: batch.id as string,
        after: { netMinor: netMinor.toString(), currency, livemode, status: batchStatus, holdReason },
        ip,
        userAgent,
      });

      return batch;
    });
  }

  async releaseHeldSettlement(
    batchId: string,
    actorId: string,
    livemode = true,
    ip?: string | null,
    userAgent?: string | null,
  ) {
    return withTransaction(this.pool, async (client) => {
      const bRes = await client.query(
        `SELECT * FROM sika.settlement_batches WHERE id = $1 FOR UPDATE`,
        [batchId],
      );
      if (bRes.rowCount === 0) throw new NotFoundException('Settlement batch not found');
      const batch = bRes.rows[0]!;
      if (batch.status !== 'held') {
        throw new ConflictException(`Settlement batch is ${batch.status as string}, not held`);
      }

      const orgId = batch.organization_id as string;
      const currency = batch.currency as CurrencyCode;
      const netMinor = toMinorUnits(batch.net_minor as string);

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

      const updated = await client.query(
        `UPDATE sika.settlement_batches SET status = 'paid', hold_reason = NULL WHERE id = $1 RETURNING *`,
        [batchId],
      );

      if (netMinor > 0n) {
        await this.ledger.postJournal(client, {
          type: 'settlement',
          description: `Release held settlement batch ${batchId}`,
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

      await this.logAudit(client, {
        actorId,
        organizationId: orgId,
        action: 'settlement_batch.released',
        entityType: 'settlement_batch',
        entityId: batchId,
        before: { status: 'held' },
        after: { status: 'paid', netMinor: netMinor.toString() },
        ip,
        userAgent,
      });

      return updated.rows[0]!;
    });
  }

  async approvePayout(
    payoutId: string,
    actorId: string,
    ip?: string | null,
    userAgent?: string | null,
  ) {
    return withTransaction(this.pool, async (client) => {
      const pRes = await client.query(
        `SELECT * FROM sika.payouts WHERE id = $1 FOR UPDATE`,
        [payoutId],
      );
      if (pRes.rowCount === 0) throw new NotFoundException('Payout not found');
      const payout = pRes.rows[0]!;
      if (payout.requested_by && payout.requested_by === actorId) {
        throw new BadRequestException('Cannot approve your own payout request');
      }
      if (payout.status !== 'pending') {
        throw new ConflictException(`Payout is ${payout.status as string}, cannot approve`);
      }

      const updated = await client.query(
        `UPDATE sika.payouts SET approved_by = $1 WHERE id = $2 RETURNING *`,
        [actorId, payoutId],
      );

      await this.logAudit(client, {
        actorId,
        organizationId: payout.organization_id as string,
        action: 'payout.approved',
        entityType: 'payout',
        entityId: payoutId,
        after: { approvedBy: actorId },
        ip,
        userAgent,
      });

      return updated.rows[0]!;
    });
  }

  async sendPayout(
    payoutId: string,
    actorId: string,
    livemode = true,
    ip?: string | null,
    userAgent?: string | null,
  ) {
    const threshold = BigInt(process.env.PAYOUT_APPROVAL_THRESHOLD_MINOR ?? '500000');

    return withTransaction(this.pool, async (client) => {
      const pRes = await client.query(
        `SELECT * FROM sika.payouts WHERE id = $1 FOR UPDATE`,
        [payoutId],
      );
      if (pRes.rowCount === 0) throw new NotFoundException('Payout not found');
      const payout = pRes.rows[0]!;
      if (payout.status !== 'pending') {
        throw new ConflictException(`Payout is already ${payout.status as string}`);
      }

      const amountMinor = toMinorUnits(payout.amount_minor as string);
      if (amountMinor > threshold && !payout.approved_by) {
        throw new BadRequestException(
          `Payout above threshold (${threshold}) requires second-person approval`,
        );
      }

      const orgId = payout.organization_id as string;
      const currency = payout.currency as CurrencyCode;

      // Release the active fund_hold placed at request time before debiting available
      const holdRes = await client.query(
        `SELECT id FROM sika.fund_holds
         WHERE source_type = 'payout' AND source_id = $1 AND released_at IS NULL`,
        [payoutId],
      );
      for (const h of holdRes.rows) {
        await this.ledger.releaseHold(client, h.id as string);
      }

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
      const orgClearingAcct = await this.ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: orgId,
        purpose: 'payout_clearing',
        currency,
        livemode,
        normalBalance: 'credit',
        allowNegative: true,
        name: `Org ${orgId} (${livemode ? 'live' : 'test'} payout_clearing)`,
      });

      const updated = await client.query(
        `UPDATE sika.payouts SET status = 'processing' WHERE id = $1 RETURNING *`,
        [payoutId],
      );

      await this.ledger.postJournal(client, {
        type: 'payout',
        description: `Send payout ${payout.reference as string}`,
        currency,
        livemode,
        sourceType: 'payout',
        sourceId: payoutId,
        idempotencyKey: `payout:${payoutId}:send`,
        lines: [
          { accountId: availableAcct.id, direction: 'debit', amountMinor },
          { accountId: orgClearingAcct.id, direction: 'credit', amountMinor },
        ],
      });

      await this.logAudit(client, {
        actorId,
        organizationId: orgId,
        action: 'payout.sent',
        entityType: 'payout',
        entityId: payoutId,
        before: { status: 'pending' },
        after: { status: 'processing', amountMinor: amountMinor.toString() },
        ip,
        userAgent,
      });

      return updated.rows[0]!;
    });
  }

  async markPayoutPaid(
    payoutId: string,
    actorId: string,
    livemode = true,
    ip?: string | null,
    userAgent?: string | null,
  ) {
    return withTransaction(this.pool, async (client) => {
      const pRes = await client.query(
        `SELECT * FROM sika.payouts WHERE id = $1 FOR UPDATE`,
        [payoutId],
      );
      if (pRes.rowCount === 0) throw new NotFoundException('Payout not found');
      const payout = pRes.rows[0]!;
      if (payout.status !== 'processing') {
        throw new ConflictException(`Payout is ${payout.status as string}, must be processing`);
      }

      const orgId = payout.organization_id as string;
      const currency = payout.currency as CurrencyCode;
      const amountMinor = toMinorUnits(payout.amount_minor as string);

      const orgClearingAcct = await this.ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: orgId,
        purpose: 'payout_clearing',
        currency,
        livemode,
        normalBalance: 'credit',
        allowNegative: true,
        name: `Org ${orgId} (${livemode ? 'live' : 'test'} payout_clearing)`,
      });

      // Final leg settles against platform `pool` (not `provider_clearing`):
      // `provider_clearing` tracks incoming customer collections owed by aggregators/telcos
      // before sweep, whereas `pool` represents Sika's actual bank/trust settlement pool
      // from which outbound merchant bank/MoMo payouts are disbursed.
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

      const paidRes = await client.query(
        `UPDATE sika.payouts SET status = 'paid' WHERE id = $1 RETURNING *`,
        [payoutId],
      );

      await this.ledger.postJournal(client, {
        type: 'payout',
        description: `Payout paid ${payout.reference as string}`,
        currency,
        livemode,
        sourceType: 'payout',
        sourceId: payoutId,
        idempotencyKey: `payout:${payoutId}:paid`,
        lines: [
          { accountId: orgClearingAcct.id, direction: 'debit', amountMinor },
          { accountId: poolAcct.id, direction: 'credit', amountMinor },
        ],
      });

      await this.logAudit(client, {
        actorId,
        organizationId: orgId,
        action: 'payout.paid',
        entityType: 'payout',
        entityId: payoutId,
        before: { status: 'processing' },
        after: { status: 'paid', amountMinor: amountMinor.toString() },
        ip,
        userAgent,
      });

      return paidRes.rows[0]!;
    });
  }

  async failOrReturnPayout(
    payoutId: string,
    actorId: string,
    targetStatus: 'failed' | 'returned',
    reason: string | undefined,
    livemode = true,
    ip?: string | null,
    userAgent?: string | null,
  ) {
    return withTransaction(this.pool, async (client) => {
      const pRes = await client.query(
        `SELECT * FROM sika.payouts WHERE id = $1 FOR UPDATE`,
        [payoutId],
      );
      if (pRes.rowCount === 0) throw new NotFoundException('Payout not found');
      const payout = pRes.rows[0]!;
      const prevStatus = payout.status as string;
      const orgId = payout.organization_id as string;
      const currency = payout.currency as CurrencyCode;
      const amountMinor = toMinorUnits(payout.amount_minor as string);

      // Release any remaining fund_hold
      const holdRes = await client.query(
        `SELECT id FROM sika.fund_holds
         WHERE source_type = 'payout' AND source_id = $1 AND released_at IS NULL`,
        [payoutId],
      );
      for (const h of holdRes.rows) {
        await this.ledger.releaseHold(client, h.id as string);
      }

      const updated = await client.query(
        `UPDATE sika.payouts
         SET status = $1::sika.payout_status,
             failure_reason = $2
         WHERE id = $3
         RETURNING *`,
        [targetStatus, reason ?? null, payoutId],
      );

      if (prevStatus === 'processing' || prevStatus === 'paid') {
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
        const sourceAcct =
          prevStatus === 'processing'
            ? await this.ledger.ensureAccount(client, {
                ownerType: 'organization',
                ownerId: orgId,
                purpose: 'payout_clearing',
                currency,
                livemode,
                normalBalance: 'credit',
                allowNegative: true,
                name: `Org ${orgId} (${livemode ? 'live' : 'test'} payout_clearing)`,
              })
            : await this.ledger.ensureAccount(client, {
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
          type: 'payout_return',
          description: `Payout ${targetStatus} ${payout.reference as string}`,
          currency,
          livemode,
          sourceType: 'payout',
          sourceId: payoutId,
          idempotencyKey: `payout:${payoutId}:${targetStatus}`,
          lines: [
            { accountId: sourceAcct.id, direction: 'debit', amountMinor },
            { accountId: availableAcct.id, direction: 'credit', amountMinor },
          ],
        });
      }

      await this.logAudit(client, {
        actorId,
        organizationId: orgId,
        action: `payout.${targetStatus}`,
        entityType: 'payout',
        entityId: payoutId,
        before: { status: prevStatus },
        after: { status: targetStatus, reason: reason ?? null },
        ip,
        userAgent,
      });

      return updated.rows[0]!;
    });
  }

  async runDailyPoolCheck(
    actorId: string,
    input: {
      currency?: CurrencyCode;
      livemode?: boolean;
      bankBalanceMinor: number | string;
      inTransitMinor?: number | string;
    },
    ip?: string | null,
    userAgent?: string | null,
  ) {
    const currency: CurrencyCode = input.currency ?? 'GHS';
    const livemode = input.livemode ?? true;
    const bankMinor = toMinorUnits(input.bankBalanceMinor);
    const inTransitMinor =
      input.inTransitMinor !== undefined ? toMinorUnits(input.inTransitMinor) : 0n;

    return withTransaction(this.pool, async (client) => {
      const liabRes = await client.query(
        `SELECT COALESCE(SUM(lb.balance_minor), 0)::bigint AS total_liabilities
         FROM sika.ledger_accounts la
         JOIN sika.ledger_balances lb ON lb.account_id = la.id
         WHERE la.currency = $1
           AND la.livemode = $2
           AND la.owner_type IN ('organization', 'wallet')
           AND la.purpose IN ('available', 'pending', 'reserve', 'payout_clearing')`,
        [currency, livemode],
      );
      const liabilitiesMinor = toMinorUnits(liabRes.rows[0]!.total_liabilities as string);

      const snapRes = await client.query(
        `INSERT INTO sika.pool_balance_snapshots
           (currency, bank_balance_minor, in_transit_minor, ledger_liabilities_minor)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [currency, bankMinor.toString(), inTransitMinor.toString(), liabilitiesMinor.toString()],
      );
      const snap = snapRes.rows[0]!;
      const diff = BigInt(snap.difference_minor as string);

      if (diff !== 0n) {
        await client.query(
          `INSERT INTO sika.notifications
             (user_id, channel, destination, template, variables, status, sent_at)
           VALUES ($1, 'email', 'ops-alerts@sika.gh', 'pool_discrepancy_alert', $2::jsonb, 'sent', now())`,
          [
            actorId,
            JSON.stringify({
              snapshotId: snap.id,
              currency,
              differenceMinor: diff.toString(),
            }),
          ],
        );

        await this.logAudit(client, {
          actorId,
          action: 'pool_discrepancy.detected',
          entityType: 'pool_balance_snapshot',
          entityId: snap.id as string,
          after: { differenceMinor: diff.toString(), currency },
          ip,
          userAgent,
        });
      }

      return snap;
    });
  }

  async clearPoolDiscrepancy(
    actorId: string,
    note: string,
    ip?: string | null,
    userAgent?: string | null,
  ) {
    return withTransaction(this.pool, async (client) => {
      const latest = await client.query(
        `SELECT * FROM sika.pool_balance_snapshots ORDER BY taken_at DESC LIMIT 1`,
      );
      if (latest.rowCount === 0) {
        throw new NotFoundException('No pool balance snapshot found');
      }
      const snap = latest.rows[0]!;

      await this.logAudit(client, {
        actorId,
        action: 'pool_discrepancy.cleared',
        entityType: 'pool_balance_snapshot',
        entityId: snap.id as string,
        before: { differenceMinor: snap.difference_minor },
        after: { cleared: true, note },
        ip,
        userAgent,
      });

      return { cleared: true, snapshotId: snap.id, note };
    });
  }

  async suspendUser(
    actorId: string,
    userId: string,
    reason: string,
    ip?: string | null,
    userAgent?: string | null,
  ) {
    return withTransaction(this.pool, async (client) => {
      const prev = await client.query(`SELECT status FROM sika.users WHERE id = $1 FOR UPDATE`, [
        userId,
      ]);
      if (prev.rowCount === 0) {
        throw new NotFoundException('User not found');
      }
      await client.query(`UPDATE sika.users SET status = 'suspended' WHERE id = $1`, [userId]);
      await client.query(
        `UPDATE sika.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId],
      );
      await this.logAudit(client, {
        actorId,
        action: 'user.suspended',
        entityType: 'user',
        entityId: userId,
        before: { status: prev.rows[0]!.status },
        after: { status: 'suspended', reason },
        ip,
        userAgent,
      });
      return { suspended: true, userId };
    });
  }

  async getStagingOtpCode(
    actorId: string,
    destination: string,
    ip?: string | null,
    userAgent?: string | null,
  ) {
    if (process.env.STAGING_OTP_VIEWER_ENABLED !== 'true' || process.env.SMS_PROVIDER_API_KEY) {
      throw new ForbiddenException(
        'Staging OTP viewer is disabled or a live SMS provider is configured',
      );
    }
    const norm = destination.includes('@')
      ? destination.trim().toLowerCase()
      : normalizeGhanaPhone(destination);
    const code = this.otpDispatcher.getLastCode(norm) ?? null;

    await withTransaction(this.pool, async (client) => {
      await this.logAudit(client, {
        actorId,
        action: 'staging_otp.viewed',
        entityType: 'otp_challenge',
        entityId: null,
        after: { destination: norm, found: Boolean(code) },
        ip,
        userAgent,
      });
    });

    return { destination: norm, code };
  }
}
