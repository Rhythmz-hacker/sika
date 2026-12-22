import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type pg from 'pg';
import { LedgerService, withTransaction } from '@sika/ledger';
import type { CurrencyCode } from '@sika/shared';
import { PG_POOL } from '../database/database.module.js';

@Injectable()
export class ControlFinanceService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  async listSettlements() {
    const res = await this.pool.query(
      `SELECT sb.*, o.display_name AS merchant_name, o.public_id AS merchant_public_id
       FROM sika.settlement_batches sb
       JOIN sika.organizations o ON o.id = sb.organization_id
       ORDER BY sb.created_at DESC
       LIMIT 100`,
    );
    return res.rows;
  }

  async holdOrReleaseSettlement(
    batchId: string,
    staffUserId: string,
    action: 'hold' | 'release',
    reason: string,
  ) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');

    return withTransaction(this.pool, async (client) => {
      const res = await client.query(
        `SELECT id, organization_id, status, hold_reason FROM sika.settlement_batches WHERE id = $1 FOR UPDATE`,
        [batchId],
      );
      if (res.rowCount === 0) throw new NotFoundException('Settlement batch not found');
      const batch = res.rows[0]!;

      const nextStatus = action === 'hold' ? 'held' : 'paid';
      const nextReason = action === 'hold' ? reason.trim() : null;

      await client.query(
        `UPDATE sika.settlement_batches SET status = $1::sika.settlement_status, hold_reason = $2 WHERE id = $3`,
        [nextStatus, nextReason, batchId],
      );

      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, organization_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, $2, $3, 'settlement_batch', $4, $5::jsonb, $6::jsonb)`,
        [
          staffUserId,
          batch.organization_id,
          action === 'hold' ? 'control.settlement_held' : 'control.settlement_released',
          batchId,
          JSON.stringify({ status: batch.status, hold_reason: batch.hold_reason }),
          JSON.stringify({ status: nextStatus, reason: reason.trim() }),
        ],
      );

      return { id: batchId, status: nextStatus };
    });
  }

  async listPayouts() {
    const res = await this.pool.query(
      `SELECT p.*, o.display_name AS merchant_name, o.public_id AS merchant_public_id,
              sa.kind AS account_kind, sa.account_last4
       FROM sika.payouts p
       JOIN sika.organizations o ON o.id = p.organization_id
       JOIN sika.settlement_accounts sa ON sa.id = p.settlement_account_id
       ORDER BY p.created_at DESC
       LIMIT 100`,
    );
    return res.rows;
  }

  async approvePayout(payoutId: string, staffUserId: string, reason: string) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');

    return withTransaction(this.pool, async (client) => {
      const res = await client.query(
        `SELECT id, organization_id, status, requested_by, approved_by
         FROM sika.payouts WHERE id = $1 FOR UPDATE`,
        [payoutId],
      );
      if (res.rowCount === 0) throw new NotFoundException('Payout not found');
      const payout = res.rows[0]!;

      if (payout.requested_by && payout.requested_by === staffUserId) {
        throw new ConflictException('Maker-checker violation: approver cannot be the requester');
      }
      if (payout.status !== 'pending') {
        throw new BadRequestException(`Payout cannot be approved in status ${payout.status}`);
      }

      await client.query(
        `UPDATE sika.payouts SET approved_by = $1 WHERE id = $2`,
        [staffUserId, payoutId],
      );

      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, organization_id, action, entity_type, entity_id, after)
         VALUES ('user', $1, $2, 'control.payout_approved', 'payout', $3, $4::jsonb)`,
        [staffUserId, payout.organization_id, payoutId, JSON.stringify({ reason: reason.trim() })],
      );

      return { id: payoutId, approvedBy: staffUserId };
    });
  }

  async getPoolStatus() {
    const snapshots = await this.pool.query(
      `SELECT id, currency, bank_balance_minor, in_transit_minor, ledger_liabilities_minor, difference_minor, taken_at
       FROM sika.pool_balance_snapshots
       ORDER BY taken_at DESC
       LIMIT 30`,
    );
    const latest = snapshots.rows[0] ?? null;
    let frozen = false;
    if (latest && Number(latest.difference_minor) !== 0) {
      const cleared = await this.pool.query(
        `SELECT 1 FROM sika.audit_logs
         WHERE action = 'pool_discrepancy.cleared' AND entity_id = $1
         LIMIT 1`,
        [latest.id],
      );
      frozen = (cleared.rowCount ?? 0) === 0;
    }
    return {
      frozen,
      latest,
      history: snapshots.rows,
    };
  }

  async clearPoolFreeze(opsAdminUserId: string, reason: string) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');

    return withTransaction(this.pool, async (client) => {
      const latest = await client.query(
        `SELECT id, difference_minor FROM sika.pool_balance_snapshots ORDER BY taken_at DESC LIMIT 1`,
      );
      if (latest.rowCount === 0) {
        throw new NotFoundException('No pool balance snapshot found');
      }
      const snap = latest.rows[0]!;
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, 'pool_discrepancy.cleared', 'pool_balance_snapshot', $2, $3::jsonb, $4::jsonb)`,
        [
          opsAdminUserId,
          snap.id,
          JSON.stringify({ differenceMinor: snap.difference_minor }),
          JSON.stringify({ cleared: true, reason: reason.trim() }),
        ],
      );
      return { frozen: false, snapshotId: snap.id, clearedBy: opsAdminUserId };
    });
  }

  async getReconciliation() {
    const [runs, items] = await Promise.all([
      this.pool.query(
        `SELECT rr.*, p.name AS provider_name
         FROM sika.reconciliation_runs rr
         JOIN sika.providers p ON p.id = rr.provider_id
         ORDER BY rr.started_at DESC LIMIT 20`,
      ),
      this.pool.query(
        `SELECT id, run_id, match, internal_amount_minor, external_amount_minor, resolution, resolution_note, created_at, resolved_at
         FROM sika.reconciliation_items
         WHERE match <> 'matched'
         ORDER BY created_at DESC LIMIT 100`,
      ),
    ]);
    return { runs: runs.rows, items: items.rows };
  }

  async resolveReconciliationItem(
    itemId: string,
    staffUserId: string,
    resolution: 'ignored' | 'adjusted' | 'escalated',
    note: string,
  ) {
    if (!note?.trim()) throw new BadRequestException('resolution note/reason is required');
    if (!['ignored', 'adjusted', 'escalated'].includes(resolution)) {
      throw new BadRequestException('Invalid resolution');
    }

    return withTransaction(this.pool, async (client) => {
      const res = await client.query(
        `SELECT id, resolution FROM sika.reconciliation_items WHERE id = $1 FOR UPDATE`,
        [itemId],
      );
      if (res.rowCount === 0) throw new NotFoundException('Reconciliation item not found');

      await client.query(
        `UPDATE sika.reconciliation_items
         SET resolution = $1::sika.recon_resolution,
             resolved_by = $2,
             resolution_note = $3,
             resolved_at = now()
         WHERE id = $4`,
        [resolution, staffUserId, note.trim(), itemId],
      );

      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, after)
         VALUES ('user', $1, 'control.reconciliation_resolved', 'reconciliation_item', $2::jsonb)`,
        [staffUserId, JSON.stringify({ itemId, resolution, note: note.trim() })],
      );

      return { id: itemId, resolution };
    });
  }

  async getLedgerExplorer(maskPersonal = false) {
    const [accounts, journals, adjustments] = await Promise.all([
      this.pool.query(
        `SELECT la.id, la.owner_type, la.owner_id, la.purpose, la.currency, la.livemode, la.normal_balance, la.name,
                COALESCE(lb.balance_minor, 0)::text AS balance_minor
         FROM sika.ledger_accounts la
         LEFT JOIN sika.ledger_balances lb ON lb.account_id = la.id
         ORDER BY la.created_at DESC
         LIMIT 50`,
      ),
      this.pool.query(
        `SELECT lt.id, lt.type, lt.description, lt.currency, lt.livemode, lt.source_type, lt.source_id, lt.posted_at AS created_at,
                json_agg(json_build_object(
                  'accountId', le.account_id,
                  'direction', le.direction,
                  'amountMinor', le.amount_minor::text
                ) ORDER BY le.id) AS entries
         FROM sika.ledger_transactions lt
         JOIN sika.ledger_entries le ON le.transaction_id = lt.id
         GROUP BY lt.id
         ORDER BY lt.posted_at DESC
         LIMIT 30`,
      ),
      this.pool.query(
        `SELECT lar.*, u.full_name AS requester_name
         FROM sika.ledger_adjustment_requests lar
         JOIN sika.users u ON u.id = lar.requested_by
         ORDER BY lar.created_at DESC
         LIMIT 30`,
      ),
    ]);
    const maskedAccounts = maskPersonal
      ? accounts.rows.map((a) => ({
          ...a,
          name: a.owner_type === 'wallet' ? 'Wallet (masked)' : a.name,
        }))
      : accounts.rows;
    return { accounts: maskedAccounts, journals: journals.rows, adjustments: adjustments.rows };
  }

  async requestLedgerAdjustment(
    staffUserId: string,
    input: {
      debitAccountId: string;
      creditAccountId: string;
      amountMinor: number;
      currency?: string;
      reason: string;
    },
  ) {
    if (!input.reason?.trim()) throw new BadRequestException('reason is required');
    if (input.debitAccountId === input.creditAccountId) {
      throw new BadRequestException('Debit and credit accounts must be different');
    }
    const amt = BigInt(input.amountMinor);
    if (amt <= 0n) throw new BadRequestException('amountMinor must be positive');

    const res = await this.pool.query(
      `INSERT INTO sika.ledger_adjustment_requests
         (debit_account_id, credit_account_id, amount_minor, currency, reason, requested_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        input.debitAccountId,
        input.creditAccountId,
        amt.toString(),
        input.currency ?? 'GHS',
        input.reason.trim(),
        staffUserId,
      ],
    );
    const reqRow = res.rows[0]!;

    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, 'control.ledger_adjustment_requested', 'ledger_adjustment_request', $2, $3::jsonb)`,
      [staffUserId, reqRow.id, JSON.stringify({ amountMinor: amt.toString(), reason: input.reason.trim() })],
    );

    return reqRow;
  }

  async decideLedgerAdjustment(
    requestId: string,
    approverUserId: string,
    input: { decision: 'approved' | 'rejected'; reason: string },
  ) {
    if (!input.reason?.trim()) throw new BadRequestException('reason is required');
    if (!['approved', 'rejected'].includes(input.decision)) {
      throw new BadRequestException('decision must be approved or rejected');
    }

    return withTransaction(this.pool, async (client) => {
      const res = await client.query(
        `SELECT * FROM sika.ledger_adjustment_requests WHERE id = $1 FOR UPDATE`,
        [requestId],
      );
      if (res.rowCount === 0) throw new NotFoundException('Adjustment request not found');
      const adj = res.rows[0]!;

      if (adj.status !== 'pending') {
        throw new BadRequestException(`Adjustment already ${adj.status}`);
      }
      if (adj.requested_by === approverUserId) {
        throw new ConflictException('Maker-checker violation: approver cannot be the requester');
      }

      let ledgerTxnId: string | null = null;
      if (input.decision === 'approved') {
        const acctRes = await client.query(
          `SELECT currency, livemode FROM sika.ledger_accounts WHERE id = $1`,
          [adj.debit_account_id],
        );
        const acct = acctRes.rows[0]!;
        const posted = await this.ledger.postJournal(client, {
          type: 'adjustment',
          description: `Manual adjustment: ${adj.reason}`,
          currency: acct.currency as CurrencyCode,
          livemode: Boolean(acct.livemode),
          sourceType: 'manual_adjustment',
          sourceId: requestId,
          idempotencyKey: `control:adj:${requestId}`,
          lines: [
            { accountId: adj.debit_account_id as string, direction: 'debit', amountMinor: BigInt(adj.amount_minor) },
            { accountId: adj.credit_account_id as string, direction: 'credit', amountMinor: BigInt(adj.amount_minor) },
          ],
        });
        ledgerTxnId = posted.id;
      }

      await client.query(
        `UPDATE sika.ledger_adjustment_requests
         SET status = $1,
             approved_by = $2,
             ledger_transaction_id = $3,
             rejection_reason = $4,
             decided_at = now()
         WHERE id = $5`,
        [
          input.decision,
          approverUserId,
          ledgerTxnId,
          input.decision === 'rejected' ? input.reason.trim() : null,
          requestId,
        ],
      );

      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
         VALUES ('user', $1, 'control.ledger_adjustment_decided', 'ledger_adjustment_request', $2, $3::jsonb)`,
        [
          approverUserId,
          requestId,
          JSON.stringify({ decision: input.decision, ledgerTxnId, reason: input.reason.trim() }),
        ],
      );

      return { id: requestId, status: input.decision, ledgerTransactionId: ledgerTxnId };
    });
  }
}
