import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type pg from 'pg';
import { withTransaction } from '@sika/ledger';
import { PG_POOL } from '../database/database.module.js';

function maskPhone(v: string | null): string | null {
  if (!v) return v;
  return v.length <= 4 ? '****' : `${v.slice(0, 4)}****${v.slice(-3)}`;
}

function maskEmail(v: string | null): string | null {
  if (!v) return v;
  const [local, dom] = v.split('@');
  if (!dom) return '***';
  return `${(local ?? '').slice(0, 2)}***@${dom}`;
}

@Injectable()
export class ControlWalletsSusuService {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async listWalletUsers(maskPersonal = false) {
    const res = await this.pool.query(
      `SELECT w.id AS wallet_id, w.user_id, u.full_name, u.phone_e164, u.email,
              u.sika_tag, w.kyc_tier, w.status, w.created_at,
              COALESCE(lb.balance_minor, 0)::text AS balance_minor
       FROM sika.wallets w
       JOIN sika.users u ON u.id = w.user_id
       LEFT JOIN sika.ledger_balances lb ON lb.account_id = w.ledger_account_id
       ORDER BY w.created_at DESC
       LIMIT 100`,
    );
    return res.rows.map((r) => ({
      ...r,
      phone_e164: maskPersonal ? maskPhone(r.phone_e164) : r.phone_e164,
      email: maskPersonal ? maskEmail(r.email) : r.email,
    }));
  }

  async getWalletUserProfile(userId: string, maskPersonal = false) {
    const userRes = await this.pool.query(
      `SELECT u.id, u.full_name, u.phone_e164, u.email, w.kyc_tier, u.status, u.created_at,
              w.id AS wallet_id, u.sika_tag, w.status AS wallet_status, w.ledger_account_id,
              COALESCE(lb.balance_minor, 0)::text AS balance_minor
       FROM sika.users u
       LEFT JOIN sika.wallets w ON w.user_id = u.id
       LEFT JOIN sika.ledger_balances lb ON lb.account_id = w.ledger_account_id
       WHERE u.id = $1`,
      [userId],
    );
    if (userRes.rowCount === 0) throw new NotFoundException('Wallet user not found');
    const u = userRes.rows[0]!;

    const [limits, devices, sessions, transfers, billPayments, susuMembers] = await Promise.all([
      this.pool.query(`SELECT * FROM sika.wallet_tier_limits WHERE tier = $1`, [u.kyc_tier]),
      this.pool.query(`SELECT id, platform, device_name, trusted, last_seen_at FROM sika.devices WHERE user_id = $1 ORDER BY last_seen_at DESC`, [userId]),
      this.pool.query(`SELECT id, platform, device_name, last_active_at, revoked_at FROM sika.sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`, [userId]),
      u.wallet_id
        ? this.pool.query(`SELECT id, reference, kind, amount_minor, status, created_at FROM sika.transfers WHERE from_wallet_id = $1 OR to_wallet_id = $1 ORDER BY created_at DESC LIMIT 20`, [u.wallet_id])
        : { rows: [] },
      u.wallet_id
        ? this.pool.query(`SELECT id, reference, biller_id, amount_minor, status, created_at FROM sika.bill_payments WHERE wallet_id = $1 ORDER BY created_at DESC LIMIT 20`, [u.wallet_id])
        : { rows: [] },
      this.pool.query(
        `SELECT sm.group_id, sg.name AS group_name, sg.status AS group_status, sm.payout_order, sm.status AS member_status
         FROM sika.susu_members sm JOIN sika.susu_groups sg ON sg.id = sm.group_id WHERE sm.user_id = $1`,
        [userId],
      ),
    ]);

    return {
      user: {
        ...u,
        phone_e164: maskPersonal ? maskPhone(u.phone_e164) : u.phone_e164,
        email: maskPersonal ? maskEmail(u.email) : u.email,
      },
      limits: limits.rows[0] ?? null,
      devices: devices.rows,
      sessions: sessions.rows,
      transfers: transfers.rows,
      billPayments: billPayments.rows,
      susuMemberships: susuMembers.rows,
    };
  }

  async walletUserAction(
    userId: string,
    staffUserId: string,
    action: 'freeze' | 'unfreeze' | 'change_tier' | 'reset_pin' | 'revoke_sessions' | 'untrust_device',
    body: { reason: string; tier?: 'tier_0' | 'tier_1' | 'tier_2'; deviceId?: string },
  ) {
    if (!body.reason?.trim()) throw new BadRequestException('reason is required');

    return withTransaction(this.pool, async (client) => {
      if (action === 'freeze' || action === 'unfreeze') {
        const nextStatus = action === 'freeze' ? 'frozen' : 'active';
        const res = await client.query(
          `UPDATE sika.wallets SET status = $1 WHERE user_id = $2 RETURNING id`,
          [nextStatus, userId],
        );
        if (res.rowCount === 0) throw new NotFoundException('Wallet not found');
      } else if (action === 'change_tier') {
        if (!body.tier || !['tier_0', 'tier_1', 'tier_2'].includes(body.tier)) {
          throw new BadRequestException('Valid tier required');
        }
        await client.query(`UPDATE sika.wallets SET kyc_tier = $1::sika.kyc_tier WHERE user_id = $2`, [body.tier, userId]);
      } else if (action === 'reset_pin') {
        await client.query(
          `UPDATE sika.users
           SET wallet_pin_hash = NULL, failed_pin_count = 0, pin_locked_until = NULL, pin_reset_required = true
           WHERE id = $1`,
          [userId],
        );
        await client.query(`UPDATE sika.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
      } else if (action === 'revoke_sessions') {
        await client.query(`UPDATE sika.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
      } else if (action === 'untrust_device') {
        if (!body.deviceId) throw new BadRequestException('deviceId required');
        await client.query(`UPDATE sika.devices SET trusted = false WHERE id = $1 AND user_id = $2`, [body.deviceId, userId]);
      }

      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
         VALUES ('user', $1, $2, 'user', $3, $4::jsonb)`,
        [staffUserId, `control.wallet_${action}`, userId, JSON.stringify({ ...body, reason: body.reason.trim() })],
      );

      return {
        userId,
        action,
        ok: true,
        ...(action === 'reset_pin' ? { requiresSmsPinSetup: true } : {}),
      };
    });
  }

  async listSusuGroups() {
    const [groups, contributions] = await Promise.all([
      this.pool.query(
        `SELECT sg.id, sg.name, sg.contribution_minor, sg.frequency, sg.status, sg.created_at,
                (SELECT COUNT(*)::int FROM sika.susu_members sm WHERE sm.group_id = sg.id) AS member_count,
                (SELECT COUNT(*)::int FROM sika.susu_contributions sc
                 JOIN sika.susu_cycles cy ON cy.id = sc.cycle_id
                 WHERE cy.group_id = sg.id AND sc.paid_at IS NULL) AS owed_count
         FROM sika.susu_groups sg
         ORDER BY sg.created_at DESC
         LIMIT 50`,
      ),
      this.pool.query(
        `SELECT sc.id, cy.group_id, sg.name AS group_name, sc.user_id, sc.amount_minor, cy.due_date AS due_at
         FROM sika.susu_contributions sc
         JOIN sika.susu_cycles cy ON cy.id = sc.cycle_id
         JOIN sika.susu_groups sg ON sg.id = cy.group_id
         WHERE sc.paid_at IS NULL
         ORDER BY cy.due_date ASC
         LIMIT 50`,
      ),
    ]);
    return { groups: groups.rows, owedContributions: contributions.rows };
  }

  async freezeSusuGroup(groupId: string, staffUserId: string, freeze: boolean, reason: string) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    const nextStatus = freeze ? 'cancelled' : 'active';
    const res = await this.pool.query(
      `UPDATE sika.susu_groups SET status = $1::sika.susu_status WHERE id = $2 RETURNING id`,
      [nextStatus, groupId],
    );
    if (res.rowCount === 0) throw new NotFoundException('Susu group not found');
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, $2, 'susu_group', $3, $4::jsonb)`,
      [staffUserId, freeze ? 'control.susu_frozen' : 'control.susu_unfrozen', groupId, JSON.stringify({ reason: reason.trim() })],
    );
    return { id: groupId, status: nextStatus };
  }
}
