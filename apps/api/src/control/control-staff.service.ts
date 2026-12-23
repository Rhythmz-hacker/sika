import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import type pg from 'pg';
import { Redis } from 'ioredis';
import { withTransaction } from '@sika/ledger';
import { normalizeGhanaPhone } from '@sika/shared';
import { AuthService } from '../auth/auth.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PG_POOL } from '../database/database.module.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

export type StaffRole = 'support' | 'risk_analyst' | 'finance' | 'ops_admin' | 'super_admin';

const VALID_STAFF_ROLES = new Set<StaffRole>([
  'support',
  'risk_analyst',
  'finance',
  'ops_admin',
  'super_admin',
]);

const ROLE_PRIORITY: Record<string, number> = {
  super_admin: 5,
  ops_admin: 4,
  finance: 3,
  risk_analyst: 2,
  support: 1,
  none: 0,
};

function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

function highestRole(roles: string[]): string {
  return [...roles].sort((a, b) => (ROLE_PRIORITY[b] ?? 0) - (ROLE_PRIORITY[a] ?? 0))[0] ?? 'none';
}

function maskPhone(v: string | null): string | null {
  if (!v) return null;
  return v.length <= 4 ? '****' : `${v.slice(0, 4)}****${v.slice(-3)}`;
}

@Injectable()
export class ControlStaffService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
  ) {}

  private validateRoles(roles: string[]): StaffRole[] {
    if (!Array.isArray(roles) || roles.length === 0) {
      throw new BadRequestException('Select at least one staff role');
    }
    const clean = Array.from(new Set(roles.map((r) => r.trim()))) as StaffRole[];
    for (const r of clean) {
      if (!VALID_STAFF_ROLES.has(r)) {
        throw new BadRequestException(`Invalid staff role: ${r}`);
      }
    }
    return clean;
  }

  private async countActiveSuperAdmins(client: pg.Pool | pg.PoolClient, excludeUserId?: string): Promise<number> {
    const res = await client.query<{ cnt: number }>(
      `SELECT COUNT(DISTINCT u.id)::int AS cnt
       FROM sika.users u
       LEFT JOIN sika.staff_roles sr ON sr.user_id = u.id
       WHERE u.status = 'active'
         AND (u.platform_role = 'super_admin' OR sr.role = 'super_admin')
         AND ($1::uuid IS NULL OR u.id <> $1)`,
      [excludeUserId ?? null],
    );
    return res.rows[0]?.cnt ?? 0;
  }

  private async syncUserRoles(
    client: pg.PoolClient,
    userId: string,
    roles: string[],
    grantedBy: string,
  ): Promise<void> {
    await client.query(`DELETE FROM sika.staff_roles WHERE user_id = $1`, [userId]);
    for (const role of roles) {
      await client.query(
        `INSERT INTO sika.staff_roles (user_id, role, granted_by)
         VALUES ($1, $2::sika.platform_role, $3)
         ON CONFLICT DO NOTHING`,
        [userId, role, grantedBy],
      );
    }
    await client.query(
      `UPDATE sika.users SET platform_role = $1::sika.platform_role WHERE id = $2`,
      [highestRole(roles), userId],
    );
  }

  async listStaff() {
    const [staffRes, pendingReqRes] = await Promise.all([
      this.pool.query(
        `SELECT u.id, u.full_name, u.email, u.phone_e164, u.platform_role, u.status,
                u.password_hash IS NOT NULL AS has_password,
                u.last_login_at, u.created_at,
                COALESCE(array_agg(DISTINCT sr.role::text) FILTER (WHERE sr.role IS NOT NULL), '{}') AS staff_roles,
                (SELECT COUNT(*)::int FROM sika.sessions s
                 WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > now()) AS active_sessions,
                (SELECT json_build_object('id', si.id, 'status', si.status, 'expiresAt', si.expires_at)
                 FROM sika.staff_invites si
                 WHERE si.user_id = u.id AND si.status = 'pending'
                 ORDER BY si.created_at DESC LIMIT 1) AS pending_invite
         FROM sika.users u
         LEFT JOIN sika.staff_roles sr ON sr.user_id = u.id
         LEFT JOIN sika.staff_invites si_any ON si_any.user_id = u.id
         WHERE u.platform_role <> 'none' OR sr.role IS NOT NULL OR si_any.id IS NOT NULL
         GROUP BY u.id
         ORDER BY u.created_at ASC`,
      ),
      this.pool.query(
        `SELECT r.*, r.requested_roles::text[] AS requested_roles, u.full_name AS target_name, req_u.full_name AS requester_name
         FROM sika.staff_role_change_requests r
         JOIN sika.users u ON u.id = r.target_user_id
         JOIN sika.users req_u ON req_u.id = r.requested_by
         WHERE r.status = 'pending'
         ORDER BY r.created_at DESC`,
      ),
    ]);

    const staff = staffRes.rows.map((r) => {
      const set = new Set<string>(((r.staff_roles as string[]) ?? []).filter((x) => x && x !== 'none'));
      if (r.platform_role && r.platform_role !== 'none') set.add(r.platform_role as string);
      const staffStatus =
        r.status === 'suspended'
          ? 'deactivated'
          : !r.has_password && r.pending_invite
            ? 'invited'
            : 'active';
      return {
        id: r.id as string,
        fullName: r.full_name as string,
        email: r.email as string,
        phoneE164: r.phone_e164 as string | null,
        roles: Array.from(set),
        status: staffStatus,
        lastLoginAt: r.last_login_at,
        activeSessions: Number(r.active_sessions ?? 0),
        pendingInvite: r.pending_invite ?? null,
        createdAt: r.created_at,
      };
    });

    return { staff, pendingRoleRequests: pendingReqRes.rows };
  }

  async inviteStaff(
    actorId: string,
    body: { fullName: string; email: string; phone: string; roles: string[]; reason: string },
    ip?: string,
  ) {
    if (!body.fullName?.trim() || !body.email?.trim() || !body.phone?.trim() || !body.reason?.trim()) {
      throw new BadRequestException('fullName, email, phone, roles, and reason are required');
    }

    const rlKey = `ratelimit:staff_invite:${actorId}`;
    const count = await this.redis.incr(rlKey);
    if (count === 1) await this.redis.expire(rlKey, 3600);
    if (count > 20) {
      throw new HttpException('Staff invite rate limit reached (20/hour)', HttpStatus.TOO_MANY_REQUESTS);
    }

    const roles = this.validateRoles(body.roles);
    const email = body.email.trim().toLowerCase();
    const phoneE164 = normalizeGhanaPhone(body.phone);
    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + 72 * 3600 * 1000);

    const result = await withTransaction(this.pool, async (client) => {
      const existing = await client.query(
        `SELECT id, email, phone_e164, platform_role FROM sika.users WHERE email = $1 OR phone_e164 = $2 LIMIT 1`,
        [email, phoneE164],
      );
      if ((existing.rowCount ?? 0) > 0) {
        throw new ConflictException('A user with this email or phone already exists');
      }

      const activeSupers = await this.countActiveSuperAdmins(client);
      const wantsSuper = roles.includes('super_admin');
      const needsSecondSuperApproval = wantsSuper && activeSupers >= 2;
      const immediateRoles = needsSecondSuperApproval
        ? roles.filter((r) => r !== 'super_admin')
        : roles;
      const assignedRoles = immediateRoles.length > 0 ? immediateRoles : (['support'] as StaffRole[]);

      const userIns = await client.query(
        `INSERT INTO sika.users (full_name, email, phone_e164, platform_role, status)
         VALUES ($1, $2, $3, $4::sika.platform_role, 'active')
         RETURNING id`,
        [body.fullName.trim(), email, phoneE164, highestRole(assignedRoles)],
      );
      const userId = userIns.rows[0]!.id as string;
      await this.syncUserRoles(client, userId, assignedRoles, actorId);

      const invIns = await client.query(
        `INSERT INTO sika.staff_invites (user_id, email, phone_e164, roles, token_hash, reason, invited_by, expires_at)
         VALUES ($1, $2, $3, $4::sika.platform_role[], $5, $6, $7, $8)
         RETURNING id`,
        [userId, email, phoneE164, assignedRoles, tokenHash, body.reason.trim(), actorId, expiresAt],
      );
      const inviteId = invIns.rows[0]!.id as string;

      let roleRequestId: string | null = null;
      if (needsSecondSuperApproval) {
        const reqIns = await client.query(
          `INSERT INTO sika.staff_role_change_requests (target_user_id, requested_roles, reason, requested_by)
           VALUES ($1, $2::sika.platform_role[], $3, $4) RETURNING id`,
          [userId, roles, body.reason.trim(), actorId],
        );
        roleRequestId = reqIns.rows[0]!.id as string;
      }

      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after, ip)
         VALUES ('user', $1, 'control.staff_invited', 'user', $2, $3::jsonb, $4::inet)`,
        [
          actorId,
          userId,
          JSON.stringify({ email, roles: assignedRoles, requestedRoles: roles, reason: body.reason.trim() }),
          ip ?? null,
        ],
      );

      await this.notifications.enqueueEmail(client, {
        to: email,
        template: 'staff_invite',
        data: {
          fullName: body.fullName.trim(),
          roles: assignedRoles,
          inviteUrl: `${this.notifications.getAppBaseUrl()}/control/invite?token=${rawToken}`,
        },
        userId,
        eventId: `staff_invite:${inviteId}`,
      });

      return {
        inviteId,
        userId,
        email,
        phoneE164,
        roles: assignedRoles,
        expiresAt: expiresAt.toISOString(),
        requiresSecondSuperAdminApproval: needsSecondSuperApproval,
        roleRequestId,
      };
    });

    const emailMode = (process.env.EMAIL_PROVIDER ?? 'log').trim().toLowerCase();
    const showLink = emailMode === 'log' || process.env.STAGING_INVITE_LINK_VISIBLE === 'true';
    const appBaseUrl = this.notifications.getAppBaseUrl();
    return {
      ...result,
      ...(showLink
        ? {
            inviteLink: `/control/invite?token=${rawToken}`,
            inviteUrl: `${appBaseUrl}/control/invite?token=${rawToken}`,
            inviteToken: rawToken,
          }
        : {}),
    };
  }

  async changeStaffRoles(
    targetUserId: string,
    actorId: string,
    rolesInput: string[],
    reason: string,
    ip?: string,
  ) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    if (targetUserId === actorId) {
      throw new ConflictException('Nobody can change their own roles');
    }
    const nextRoles = this.validateRoles(rolesInput);

    return withTransaction(this.pool, async (client) => {
      const userRes = await client.query(
        `SELECT id, platform_role, status FROM sika.users WHERE id = $1 FOR UPDATE`,
        [targetUserId],
      );
      if (userRes.rowCount === 0) throw new NotFoundException('Staff member not found');

      const srRes = await client.query<{ role: string }>(
        `SELECT role::text AS role FROM sika.staff_roles WHERE user_id = $1`,
        [targetUserId],
      );
      const curSet = new Set<string>(srRes.rows.map((r) => r.role).filter((r) => r && r !== 'none'));
      if (userRes.rows[0]!.platform_role && userRes.rows[0]!.platform_role !== 'none') {
        curSet.add(userRes.rows[0]!.platform_role as string);
      }
      const prevRoles = Array.from(curSet);
      const hadSuper = prevRoles.includes('super_admin');
      const wantsSuper = nextRoles.includes('super_admin');

      if (hadSuper && !wantsSuper) {
        const remainingSupers = await this.countActiveSuperAdmins(client, targetUserId);
        if (remainingSupers === 0) {
          throw new ConflictException('Cannot remove or demote the last active super_admin');
        }
      }

      if (hadSuper !== wantsSuper) {
        const totalActiveSupers = await this.countActiveSuperAdmins(client);
        if (totalActiveSupers >= 2) {
          const reqIns = await client.query(
            `INSERT INTO sika.staff_role_change_requests (target_user_id, requested_roles, reason, requested_by)
             VALUES ($1, $2::sika.platform_role[], $3, $4) RETURNING id`,
            [targetUserId, nextRoles, reason.trim(), actorId],
          );
          await client.query(
            `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
             VALUES ('user', $1, 'control.staff_role_change_requested', 'user', $2, $3::jsonb, $4::jsonb, $5::inet)`,
            [
              actorId,
              targetUserId,
              JSON.stringify({ roles: prevRoles }),
              JSON.stringify({ requestedRoles: nextRoles, reason: reason.trim() }),
              ip ?? null,
            ],
          );
          return { status: 'pending_approval', requestId: reqIns.rows[0]!.id as string, roles: prevRoles };
        }
      }

      await this.syncUserRoles(client, targetUserId, nextRoles, actorId);
      await client.query(
        `UPDATE sika.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
        [targetUserId],
      );
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
         VALUES ('user', $1, 'control.staff_roles_updated', 'user', $2, $3::jsonb, $4::jsonb, $5::inet)`,
        [
          actorId,
          targetUserId,
          JSON.stringify({ roles: prevRoles }),
          JSON.stringify({ roles: nextRoles, reason: reason.trim() }),
          ip ?? null,
        ],
      );
      const uRes = await client.query<{ email: string | null; full_name: string }>(
        `SELECT email, full_name FROM sika.users WHERE id = $1`,
        [targetUserId],
      );
      if (uRes.rows[0]?.email) {
        await this.notifications.enqueueEmail(client, {
          to: uRes.rows[0].email,
          template: 'staff_role_changed',
          data: {
            fullName: uRes.rows[0].full_name,
            roles: nextRoles,
            reason: reason.trim(),
            controlUrl: `${this.notifications.getAppBaseUrl()}/control`,
          },
          userId: targetUserId,
        });
      }
      return { status: 'updated', userId: targetUserId, roles: nextRoles };
    });
  }

  async decideRoleChangeRequest(
    reqId: string,
    actorId: string,
    decision: 'approved' | 'rejected',
    reason: string,
    ip?: string,
  ) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    return withTransaction(this.pool, async (client) => {
      const reqRes = await client.query(
        `SELECT *, requested_roles::text[] AS requested_roles FROM sika.staff_role_change_requests WHERE id = $1 FOR UPDATE`,
        [reqId],
      );
      if (reqRes.rowCount === 0) throw new NotFoundException('Role change request not found');
      const r = reqRes.rows[0]!;
      if (r.status !== 'pending') throw new ConflictException('Role change request already decided');
      if (r.requested_by === actorId) {
        throw new ConflictException('A second super_admin must approve this change');
      }

      const nextRoles = r.requested_roles as string[];
      if (decision === 'approved' && !nextRoles.includes('super_admin')) {
        const remaining = await this.countActiveSuperAdmins(client, r.target_user_id as string);
        if (remaining === 0) {
          throw new ConflictException('Cannot remove the last active super_admin');
        }
      }

      await client.query(
        `UPDATE sika.staff_role_change_requests
         SET status = $1, approved_by = $2, decision_reason = $3, decided_at = now()
         WHERE id = $4`,
        [decision, actorId, reason.trim(), reqId],
      );

      if (decision === 'approved') {
        await this.syncUserRoles(client, r.target_user_id as string, nextRoles, actorId);
        await client.query(
          `UPDATE sika.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
          [r.target_user_id],
        );
      }

      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after, ip)
         VALUES ('user', $1, $2, 'user', $3, $4::jsonb, $5::inet)`,
        [
          actorId,
          `control.staff_role_change_${decision}`,
          r.target_user_id,
          JSON.stringify({ requestId: reqId, roles: nextRoles, reason: reason.trim() }),
          ip ?? null,
        ],
      );

      return { id: reqId, status: decision, userId: r.target_user_id, roles: nextRoles };
    });
  }

  async deactivateStaff(targetUserId: string, actorId: string, reason: string, ip?: string) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    if (targetUserId === actorId) {
      throw new ConflictException('You cannot deactivate yourself');
    }
    return withTransaction(this.pool, async (client) => {
      const cur = await client.query(`SELECT id, status, platform_role FROM sika.users WHERE id = $1 FOR UPDATE`, [targetUserId]);
      if (cur.rowCount === 0) throw new NotFoundException('User not found');

      const remainingSupers = await this.countActiveSuperAdmins(client, targetUserId);
      const isSuper = await client.query(
        `SELECT 1 FROM sika.staff_roles WHERE user_id = $1 AND role = 'super_admin'`,
        [targetUserId],
      );
      if ((cur.rows[0]!.platform_role === 'super_admin' || (isSuper.rowCount ?? 0) > 0) && remainingSupers === 0) {
        throw new ConflictException('Cannot deactivate the last active super_admin');
      }

      await client.query(`UPDATE sika.users SET status = 'suspended' WHERE id = $1`, [targetUserId]);
      const deactUser = await client.query<{ email: string | null; full_name: string }>(
        `SELECT email, full_name FROM sika.users WHERE id = $1`,
        [targetUserId],
      );
      if (deactUser.rows[0]?.email) {
        await this.notifications.enqueueEmail(client, {
          to: deactUser.rows[0].email,
          template: 'staff_deactivated',
          data: {
            fullName: deactUser.rows[0].full_name,
            reason: reason.trim(),
          },
          userId: targetUserId,
        });
      }
      await client.query(
        `UPDATE sika.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
        [targetUserId],
      );
      await client.query(
        `UPDATE sika.staff_invites
         SET status = 'cancelled', cancelled_at = now(), cancelled_by = $2
         WHERE user_id = $1 AND status = 'pending'`,
        [targetUserId, actorId],
      );
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
         VALUES ('user', $1, 'control.staff_deactivated', 'user', $2, $3::jsonb, $4::jsonb, $5::inet)`,
        [
          actorId,
          targetUserId,
          JSON.stringify({ status: cur.rows[0]!.status }),
          JSON.stringify({ status: 'suspended', reason: reason.trim() }),
          ip ?? null,
        ],
      );
      return { userId: targetUserId, status: 'deactivated' };
    });
  }

  async reactivateStaff(targetUserId: string, actorId: string, reason: string, ip?: string) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    const res = await this.pool.query(
      `UPDATE sika.users SET status = 'active' WHERE id = $1 RETURNING id`,
      [targetUserId],
    );
    if (res.rowCount === 0) throw new NotFoundException('User not found');
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after, ip)
       VALUES ('user', $1, 'control.staff_reactivated', 'user', $2, $3::jsonb, $4::inet)`,
      [actorId, targetUserId, JSON.stringify({ status: 'active', reason: reason.trim() }), ip ?? null],
    );
    return { userId: targetUserId, status: 'active' };
  }

  async forceSignOutStaff(targetUserId: string, actorId: string, reason: string, ip?: string) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    await this.pool.query(
      `UPDATE sika.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
      [targetUserId],
    );
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after, ip)
       VALUES ('user', $1, 'control.staff_forced_signout', 'user', $2, $3::jsonb, $4::inet)`,
      [actorId, targetUserId, JSON.stringify({ reason: reason.trim() }), ip ?? null],
    );
    return { userId: targetUserId, signedOut: true };
  }

  async resendInvite(inviteId: string, actorId: string, reason: string, ip?: string) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + 72 * 3600 * 1000);

    const out = await withTransaction(this.pool, async (client) => {
      const cur = await client.query(`SELECT * FROM sika.staff_invites WHERE id = $1 FOR UPDATE`, [inviteId]);
      if (cur.rowCount === 0) throw new NotFoundException('Invite not found');
      const old = cur.rows[0]!;
      await client.query(
        `UPDATE sika.staff_invites SET status = 'cancelled', cancelled_at = now(), cancelled_by = $2 WHERE id = $1 AND status = 'pending'`,
        [inviteId, actorId],
      );
      const ins = await client.query(
        `INSERT INTO sika.staff_invites (user_id, email, phone_e164, roles, token_hash, reason, invited_by, expires_at)
         VALUES ($1, $2, $3, $4::sika.platform_role[], $5, $6, $7, $8) RETURNING id`,
        [old.user_id, old.email, old.phone_e164, old.roles, tokenHash, reason.trim(), actorId, expiresAt],
      );
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after, ip)
         VALUES ('user', $1, 'control.staff_invite_resent', 'user', $2, $3::jsonb, $4::inet)`,
        [actorId, old.user_id, JSON.stringify({ inviteId: ins.rows[0]!.id, reason: reason.trim() }), ip ?? null],
      );
      const resendUser = await client.query<{ email: string | null; full_name: string }>(
        `SELECT email, full_name FROM sika.users WHERE id = $1`,
        [old.user_id],
      );
      if (resendUser.rows[0]?.email) {
        await this.notifications.enqueueEmail(client, {
          to: resendUser.rows[0].email,
          template: 'staff_invite',
          data: {
            fullName: resendUser.rows[0].full_name,
            roles: old.roles as string[],
            inviteUrl: `${this.notifications.getAppBaseUrl()}/control/invite?token=${rawToken}`,
          },
          userId: old.user_id as string,
          eventId: `staff_invite:${ins.rows[0]!.id}`,
        });
      }
      return { inviteId: ins.rows[0]!.id as string, expiresAt: expiresAt.toISOString() };
    });

    const emailMode = (process.env.EMAIL_PROVIDER ?? 'log').trim().toLowerCase();
    const showLink = emailMode === 'log' || process.env.STAGING_INVITE_LINK_VISIBLE === 'true';
    const appBaseUrl = this.notifications.getAppBaseUrl();
    return {
      ...out,
      ...(showLink
        ? {
            inviteLink: `/control/invite?token=${rawToken}`,
            inviteUrl: `${appBaseUrl}/control/invite?token=${rawToken}`,
            inviteToken: rawToken,
          }
        : {}),
    };
  }

  async cancelInvite(inviteId: string, actorId: string, reason: string, ip?: string) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    const res = await this.pool.query(
      `UPDATE sika.staff_invites
       SET status = 'cancelled', cancelled_at = now(), cancelled_by = $2
       WHERE id = $1 AND status = 'pending'
       RETURNING user_id`,
      [inviteId, actorId],
    );
    if (res.rowCount === 0) throw new NotFoundException('Pending invite not found');
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after, ip)
       VALUES ('user', $1, 'control.staff_invite_cancelled', 'user', $2, $3::jsonb, $4::inet)`,
      [actorId, res.rows[0]!.user_id, JSON.stringify({ inviteId, reason: reason.trim() }), ip ?? null],
    );
    return { inviteId, status: 'cancelled' };
  }

  // ---- Invite Accept Flow ----
  private async getValidInviteByToken(token: string) {
    if (!token?.trim()) throw new BadRequestException('Invite token is required');
    const tokenHash = hashToken(token.trim());
    const res = await this.pool.query(
      `SELECT si.*, si.roles::text[] AS roles, u.full_name, u.status AS user_status
       FROM sika.staff_invites si
       JOIN sika.users u ON u.id = si.user_id
       WHERE si.token_hash = $1`,
      [tokenHash],
    );
    if (res.rowCount === 0) throw new NotFoundException('Invalid invite token');
    const inv = res.rows[0]!;
    if (inv.status !== 'pending') {
      throw new BadRequestException(`Invite token is ${inv.status}`);
    }
    if (new Date(inv.expires_at as string).getTime() <= Date.now()) {
      throw new BadRequestException('Invite token has expired');
    }
    if (inv.user_status !== 'active') {
      throw new BadRequestException('This staff account has been deactivated');
    }
    return inv;
  }

  async lookupInvite(token: string) {
    const inv = await this.getValidInviteByToken(token);
    return {
      fullName: inv.full_name as string,
      email: inv.email as string,
      phoneMasked: maskPhone(inv.phone_e164 as string),
      roles: inv.roles as string[],
      expiresAt: inv.expires_at,
    };
  }

  async sendInviteOtp(token: string) {
    const inv = await this.getValidInviteByToken(token);
    await this.auth.requestOtp({
      destination: inv.phone_e164 as string,
      purpose: 'signup',
      channel: 'sms',
    });
    return { sent: true, phoneMasked: maskPhone(inv.phone_e164 as string) };
  }

  async acceptInvite(
    body: { token: string; otpCode: string; password: string },
    ip?: string,
    userAgent?: string,
  ) {
    if (!body.password || body.password.length < 10) {
      throw new BadRequestException('Password must be at least 10 characters');
    }
    const inv = await this.getValidInviteByToken(body.token);

    // Verify phone OTP first
    const verified = await this.auth.verifyOtp({
      destination: inv.phone_e164 as string,
      purpose: 'signup',
      code: body.otpCode,
      ip,
      userAgent,
    });

    const passwordHash = await argon2.hash(body.password, { type: argon2.argon2id });
    await withTransaction(this.pool, async (client) => {
      await client.query(
        `UPDATE sika.users
         SET password_hash = $1, phone_verified_at = now(), email_verified_at = now()
         WHERE id = $2`,
        [passwordHash, inv.user_id],
      );
      await client.query(
        `UPDATE sika.staff_invites SET status = 'accepted', accepted_at = now() WHERE id = $1`,
        [inv.id],
      );
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after, ip)
         VALUES ('user', $1, 'control.staff_invite_accepted', 'user', $1, $2::jsonb, $3::inet)`,
        [inv.user_id, JSON.stringify({ inviteId: inv.id, roles: inv.roles }), ip ?? null],
      );
    });

    return {
      user: {
        id: inv.user_id as string,
        email: inv.email as string,
        roles: inv.roles as string[],
      },
      tokens: verified.tokens,
    };
  }
}
