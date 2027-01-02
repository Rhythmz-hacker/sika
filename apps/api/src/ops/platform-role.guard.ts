import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type pg from 'pg';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { PG_POOL } from '../database/database.module.js';

export const PLATFORM_ROLES_KEY = 'platform_roles';
export const RequirePlatformRoles = (...roles: string[]) => SetMetadata(PLATFORM_ROLES_KEY, roles);

const ROLE_PRIORITY: Record<string, number> = {
  super_admin: 5,
  ops_admin: 4,
  finance: 3,
  risk_analyst: 2,
  support: 1,
  none: 0,
};

@Injectable()
export class PlatformRoleGuard implements CanActivate {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    const userId = req.user?.userId;
    if (!userId) {
      throw new ForbiddenException('Platform access denied');
    }

    const res = await this.pool.query(
      `SELECT u.platform_role, u.status,
              COALESCE(array_agg(sr.role::text) FILTER (WHERE sr.role IS NOT NULL), '{}') AS staff_roles
       FROM sika.users u
       LEFT JOIN sika.staff_roles sr ON sr.user_id = u.id
       WHERE u.id = $1
       GROUP BY u.id`,
      [userId],
    );
    if (res.rowCount === 0 || res.rows[0]!.status !== 'active') {
      throw new ForbiddenException('Platform access denied');
    }

    const baseRole = res.rows[0]!.platform_role as string;
    const rawArr = (res.rows[0]!.staff_roles as string[]) ?? [];
    const roleSet = new Set<string>(rawArr.filter((r) => r && r !== 'none'));
    if (baseRole && baseRole !== 'none') {
      roleSet.add(baseRole);
    }
    const effectiveRoles = Array.from(roleSet);
    const highestRole =
      effectiveRoles.sort((a, b) => (ROLE_PRIORITY[b] ?? 0) - (ROLE_PRIORITY[a] ?? 0))[0] ??
      'none';

    if (req.user) {
      req.user.platformRole = highestRole;
      req.user.platformRoles = effectiveRoles;
    }

    const required = this.reflector.getAllAndOverride<string[]>(PLATFORM_ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!required || required.length === 0) {
      if (effectiveRoles.length === 0) {
        throw new ForbiddenException('Platform staff role required');
      }
      return true;
    }

    if (!effectiveRoles.some((r) => required.includes(r))) {
      throw new ForbiddenException('Insufficient platform role');
    }
    return true;
  }
}
