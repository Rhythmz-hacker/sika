import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { LedgerService, withTransaction } from '@sika/ledger';
import { assertPositiveMinor, generateReference, normalizeGhanaPhone, toMinorUnits } from '@sika/shared';
import { PG_POOL } from '../database/database.module.js';

@Injectable()
export class DashboardService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  async getSummary(orgId: string, livemode: boolean) {
    const balances = await withTransaction(this.pool, async (client) => {
      const out: Record<string, { balanceMinor: string; heldMinor: string; availableMinor: string }> = {};
      for (const purpose of ['available', 'pending', 'reserve'] as const) {
        const acct = await this.ledger.ensureAccount(client, {
          ownerType: 'organization',
          ownerId: orgId,
          purpose,
          currency: 'GHS',
          livemode,
          normalBalance: 'credit',
          allowNegative: false,
          name: `Org ${orgId} (${livemode ? 'live' : 'test'} ${purpose})`,
        });
        const bal = await this.ledger.getBalance(client, acct.id);
        out[purpose] = {
          balanceMinor: bal.balanceMinor.toString(),
          heldMinor: bal.heldMinor.toString(),
          availableMinor: bal.availableMinor.toString(),
        };
      }
      return out;
    });

    const todayRes = await this.pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'succeeded')::int AS successful_count,
         COUNT(*)::int AS attempted_count,
         COALESCE(SUM(amount_minor) FILTER (WHERE status = 'succeeded'), 0)::text AS volume_minor,
         COALESCE(ROUND(100.0 * COUNT(*) FILTER (WHERE status = 'succeeded') / NULLIF(COUNT(*), 0), 1), 0)::text AS success_rate_pct
       FROM sika.payments
       WHERE organization_id = $1 AND livemode = $2
         AND created_at >= date_trunc('day', now() AT TIME ZONE 'Africa/Accra')`,
      [orgId, livemode],
    );

    const volumeSeriesRes = await this.pool.query(
      `SELECT
         to_char(date_trunc('day', created_at AT TIME ZONE 'Africa/Accra'), 'YYYY-MM-DD') AS day,
         COALESCE(SUM(amount_minor) FILTER (WHERE status = 'succeeded'), 0)::text AS volume_minor,
         COUNT(*) FILTER (WHERE status = 'succeeded')::int AS count
       FROM sika.payments
       WHERE organization_id = $1 AND livemode = $2
         AND created_at >= now() - interval '7 days'
       GROUP BY 1
       ORDER BY 1 ASC`,
      [orgId, livemode],
    );

    const mixRes = await this.pool.query(
      `SELECT rail, COUNT(*)::int AS count,
              COALESCE(SUM(amount_minor) FILTER (WHERE status = 'succeeded'), 0)::text AS volume_minor
       FROM sika.payments
       WHERE organization_id = $1 AND livemode = $2
       GROUP BY rail
       ORDER BY count DESC`,
      [orgId, livemode],
    );

    const recentRes = await this.pool.query(
      `SELECT id, reference, amount_minor, fee_minor, net_minor, currency, rail, status,
              payer_phone_e164, payer_name_resolved, created_at
       FROM sika.payments
       WHERE organization_id = $1 AND livemode = $2
       ORDER BY created_at DESC
       LIMIT 10`,
      [orgId, livemode],
    );

    return {
      organizationId: orgId,
      livemode,
      currency: 'GHS',
      balances,
      today: todayRes.rows[0],
      volumeSeries: volumeSeriesRes.rows,
      paymentMix: mixRes.rows,
      recentPayments: recentRes.rows,
    };
  }

  async listPayments(orgId: string, livemode: boolean) {
    const res = await this.pool.query(
      `SELECT id, reference, merchant_reference, amount_minor, fee_minor, net_minor, refunded_minor,
              currency, rail, status, payer_phone_e164, payer_name_resolved, created_at, succeeded_at
       FROM sika.payments
       WHERE organization_id = $1 AND livemode = $2
       ORDER BY created_at DESC
       LIMIT 100`,
      [orgId, livemode],
    );
    return res.rows;
  }

  async getPaymentDetail(orgId: string, livemode: boolean, reference: string) {
    const payRes = await this.pool.query(
      `SELECT * FROM sika.payments
       WHERE organization_id = $1 AND livemode = $2 AND reference = $3`,
      [orgId, livemode, reference],
    );
    if (payRes.rowCount === 0) {
      throw new NotFoundException('Payment not found');
    }
    const payment = payRes.rows[0]!;
    const attempts = await this.pool.query(
      `SELECT pa.*, p.name AS provider_name
       FROM sika.payment_attempts pa
       JOIN sika.providers p ON p.id = pa.provider_id
       WHERE pa.payment_id = $1
       ORDER BY pa.attempt_number ASC`,
      [payment.id],
    );
    const refunds = await this.pool.query(
      `SELECT * FROM sika.refunds WHERE payment_id = $1 ORDER BY created_at DESC`,
      [payment.id],
    );
    return {
      payment,
      attempts: attempts.rows,
      refunds: refunds.rows,
    };
  }

  async listPayouts(orgId: string) {
    const res = await this.pool.query(
      `SELECT p.*, sa.kind, sa.bank_code, sa.rail, sa.account_last4, sa.resolved_name
       FROM sika.payouts p
       JOIN sika.settlement_accounts sa ON sa.id = p.settlement_account_id
       WHERE p.organization_id = $1
       ORDER BY p.created_at DESC
       LIMIT 50`,
      [orgId],
    );
    return res.rows;
  }

  async requestPayout(
    orgId: string,
    userId: string,
    input: { settlementAccountId: string; amountMinor: number | string },
  ) {
    const amountMinor = assertPositiveMinor(input.amountMinor, 'amountMinor');
    const reference = generateReference('PO');

    return withTransaction(this.pool, async (client) => {
      // 1. Block payouts if any active settlement account was added/changed within 48 hours
      const recentAccount = await client.query(
        `SELECT id, created_at FROM sika.settlement_accounts
         WHERE organization_id = $1
           AND disabled_at IS NULL
           AND created_at >= now() - interval '48 hours'
         LIMIT 1`,
        [orgId],
      );
      if (recentAccount.rowCount && recentAccount.rowCount > 0) {
        throw new ForbiddenException(
          'Payouts are blocked for 48 hours after adding or changing a payout account',
        );
      }

      // 2. Block all payouts if latest daily pool check has an uncleared discrepancy
      const poolSnap = await client.query(
        `SELECT id, difference_minor, taken_at
         FROM sika.pool_balance_snapshots
         ORDER BY taken_at DESC
         LIMIT 1`,
      );
      if (poolSnap.rowCount && poolSnap.rowCount > 0 && BigInt(poolSnap.rows[0]!.difference_minor) !== 0n) {
        const cleared = await client.query(
          `SELECT 1 FROM sika.audit_logs
           WHERE action = 'pool_discrepancy.cleared'
             AND created_at > $1
           LIMIT 1`,
          [poolSnap.rows[0]!.taken_at],
        );
        if (cleared.rowCount === 0) {
          throw new ForbiddenException(
            'Payouts are blocked due to an uncleared pool balance discrepancy',
          );
        }
      }

      const saRes = await client.query(
        `SELECT id FROM sika.settlement_accounts
         WHERE id = $1 AND organization_id = $2 AND disabled_at IS NULL`,
        [input.settlementAccountId, orgId],
      );
      if (saRes.rowCount === 0) {
        throw new NotFoundException('Settlement account not found');
      }

      const availAcct = await this.ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: orgId,
        purpose: 'available',
        currency: 'GHS',
        livemode: true,
        normalBalance: 'credit',
        allowNegative: false,
        name: `Org ${orgId} (live available)`,
      });

      const availBal = await this.ledger.getBalance(client, availAcct.id);
      if (availBal.availableMinor < amountMinor) {
        throw new BadRequestException(
          `Insufficient available balance for payout: requested=${amountMinor}, available=${availBal.availableMinor}`,
        );
      }

      const poRes = await client.query(
        `INSERT INTO sika.payouts
           (reference, organization_id, settlement_account_id, amount_minor, currency, requested_by)
         VALUES ($1, $2, $3, $4, 'GHS', $5)
         RETURNING *`,
        [reference, orgId, input.settlementAccountId, amountMinor.toString(), userId],
      );
      const payout = poRes.rows[0]!;

      await this.ledger.placeHold(client, {
        accountId: availAcct.id,
        amountMinor,
        reason: `Pending payout ${reference}`,
        sourceType: 'payout',
        sourceId: payout.id as string,
      });

      return payout;
    });
  }

  async listPaymentLinks(orgId: string, livemode: boolean) {
    const res = await this.pool.query(
      `SELECT * FROM sika.payment_links
       WHERE organization_id = $1 AND livemode = $2
       ORDER BY created_at DESC`,
      [orgId, livemode],
    );
    return res.rows;
  }

  async createPaymentLink(
    orgId: string,
    livemode: boolean,
    input: { title: string; description?: string; amountMinor?: number | string; slug?: string },
  ) {
    if (!input.title?.trim()) {
      throw new BadRequestException('title is required');
    }
    const slug =
      input.slug?.trim().toLowerCase() ||
      `sika-${randomBytes(3).toString('hex')}`;
    const amount =
      input.amountMinor !== undefined && input.amountMinor !== ''
        ? toMinorUnits(input.amountMinor).toString()
        : null;

    const res = await this.pool.query(
      `INSERT INTO sika.payment_links
         (organization_id, livemode, slug, title, description, amount_minor, currency)
       VALUES ($1, $2, $3, $4, $5, $6, 'GHS')
       RETURNING *`,
      [orgId, livemode, slug, input.title.trim(), input.description?.trim() ?? null, amount],
    );
    return res.rows[0];
  }

  async listEvents(orgId: string, livemode: boolean) {
    const res = await this.pool.query(
      `SELECT e.id, e.type, e.entity_type, e.entity_id, e.payload, e.created_at,
              COALESCE(
                json_agg(
                  json_build_object(
                    'id', wd.id,
                    'status', wd.status,
                    'attemptCount', wd.attempt_count,
                    'lastHttpStatus', wd.last_http_status,
                    'deliveredAt', wd.delivered_at
                  )
                ) FILTER (WHERE wd.id IS NOT NULL),
                '[]'::json
              ) AS deliveries
       FROM sika.events e
       LEFT JOIN sika.webhook_deliveries wd ON wd.event_id = e.id
       WHERE e.organization_id = $1 AND e.livemode = $2
       GROUP BY e.id
       ORDER BY e.created_at DESC
       LIMIT 50`,
      [orgId, livemode],
    );
    return res.rows;
  }

  async listMembers(orgId: string) {
    const members = await this.pool.query(
      `SELECT om.role, om.joined_at, u.id AS user_id, u.full_name, u.email, u.phone_e164
       FROM sika.organization_members om
       JOIN sika.users u ON u.id = om.user_id
       WHERE om.organization_id = $1 AND om.removed_at IS NULL
       ORDER BY om.joined_at ASC`,
      [orgId],
    );
    const invites = await this.pool.query(
      `SELECT id, email, phone_e164, role, expires_at, accepted_at, created_at
       FROM sika.organization_invites
       WHERE organization_id = $1 AND accepted_at IS NULL
       ORDER BY created_at DESC`,
      [orgId],
    );
    return { members: members.rows, invites: invites.rows };
  }

  async inviteMember(
    orgId: string,
    invitedBy: string,
    input: { email?: string; phone?: string; role: 'admin' | 'developer' | 'finance' | 'support' | 'viewer' },
  ) {
    if (!input.email && !input.phone) {
      throw new BadRequestException('email or phone is required');
    }
    const email = input.email ? input.email.trim().toLowerCase() : null;
    const phone = input.phone ? normalizeGhanaPhone(input.phone) : null;
    const tokenHash = createHash('sha256').update(randomBytes(32)).digest('hex');

    const res = await this.pool.query(
      `INSERT INTO sika.organization_invites
         (organization_id, email, phone_e164, role, token_hash, invited_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, email, phone_e164, role, expires_at, created_at`,
      [orgId, email, phone, input.role, tokenHash, invitedBy],
    );
    return res.rows[0];
  }

  async removeMember(orgId: string, actorUserId: string, memberUserId: string) {
    if (actorUserId === memberUserId) {
      throw new BadRequestException('You cannot remove yourself from the organization');
    }
    const res = await this.pool.query(
      `UPDATE sika.organization_members
       SET removed_at = now()
       WHERE organization_id = $1 AND user_id = $2 AND removed_at IS NULL
       RETURNING user_id`,
      [orgId, memberUserId],
    );
    if (res.rowCount === 0) {
      throw new NotFoundException('Organization member not found');
    }
  }
}
