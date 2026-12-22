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
      `SELECT platform_role, status FROM sika.users WHERE id = $1`,
      [userId],
    );
    if (res.rowCount === 0 || res.rows[0]!.status !== 'active') {
      throw new ForbiddenException('Platform access denied');
    }

    const role = res.rows[0]!.platform_role as string;
    if (req.user) {
      req.user.platformRole = role as AuthenticatedUser['platformRole'];
    }
    const required = this.reflector.getAllAndOverride<string[]>(PLATFORM_ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!required || required.length === 0) {
      if (role === 'none') {
        throw new ForbiddenException('Platform staff role required');
      }
      return true;
    }

    if (!required.includes(role)) {
      throw new ForbiddenException(`Requires platform role: ${required.join(', ')}`);
    }

    return true;
  }
}
