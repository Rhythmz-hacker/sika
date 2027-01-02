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

export const ORG_ROLES_KEY = 'org_roles';
export const RequireOrgRoles = (...roles: string[]) => SetMetadata(ORG_ROLES_KEY, roles);

export interface OrgRequest extends Request {
  user?: AuthenticatedUser;
  orgRole?: string;
}

@Injectable()
export class OrgMemberGuard implements CanActivate {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<OrgRequest>();
    const userId = req.user?.userId;
    const orgId = req.params.orgId;
    if (!userId || !orgId) {
      throw new ForbiddenException('Organization access denied');
    }

    const res = await this.pool.query(
      `SELECT role FROM sika.organization_members
       WHERE organization_id = $1 AND user_id = $2 AND removed_at IS NULL`,
      [orgId, userId],
    );
    if (res.rowCount === 0) {
      throw new ForbiddenException('You are not a member of this organization');
    }

    const role = res.rows[0]!.role as string;
    req.orgRole = role;

    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ORG_ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (requiredRoles && requiredRoles.length > 0 && !requiredRoles.includes(role)) {
      throw new ForbiddenException(`Requires one of roles: ${requiredRoles.join(', ')}`);
    }

    return true;
  }
}
