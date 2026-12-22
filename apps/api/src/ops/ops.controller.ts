import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type pg from 'pg';
import type { Request } from 'express';
import { LedgerService, withTransaction } from '@sika/ledger';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser, JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { PG_POOL } from '../database/database.module.js';
import { PlatformRoleGuard, RequirePlatformRoles } from './platform-role.guard.js';

@Controller('v1/ops')
@UseGuards(JwtAuthGuard, PlatformRoleGuard)
export class OpsController {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  @Post('organizations/:orgId/kyc-decision')
  @HttpCode(200)
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  async decideKyc(
    @Param('orgId') orgId: string,
    @CurrentUser() reviewer: AuthenticatedUser,
    @Body() body: { decision: 'approved' | 'rejected'; notes?: string },
    @Req() req: Request,
  ) {
    if (!['approved', 'rejected'].includes(body.decision)) {
      throw new BadRequestException('decision must be approved or rejected');
    }

    return withTransaction(this.pool, async (client) => {
      const orgRes = await client.query(`SELECT * FROM organizations WHERE id = $1 FOR UPDATE`, [
        orgId,
      ]);
      if (orgRes.rowCount === 0) {
        throw new NotFoundException('Organization not found');
      }
      const org = orgRes.rows[0]!;

      const bpRes = await client.query(
        `SELECT kyc_status FROM business_profiles WHERE organization_id = $1 FOR UPDATE`,
        [orgId],
      );
      if (bpRes.rowCount === 0) {
        throw new BadRequestException('Organization has no business profile');
      }

      const prevKyc = bpRes.rows[0]!.kyc_status as string;
      const prevOrgStatus = org.status as string;
      const nextOrgStatus = body.decision === 'approved' ? 'live' : 'test_only';

      await client.query(
        `UPDATE business_profiles
         SET kyc_status = $1,
             kyc_reviewed_by = $2,
             kyc_reviewed_at = now(),
             kyc_notes = $3
         WHERE organization_id = $4`,
        [body.decision, reviewer.userId, body.notes ?? null, orgId],
      );

      await client.query(
        `UPDATE organizations
         SET status = $1::org_status,
             went_live_at = CASE WHEN $1::text = 'live' THEN COALESCE(went_live_at, now()) ELSE went_live_at END
         WHERE id = $2`,
        [nextOrgStatus, orgId],
      );

      if (body.decision === 'approved') {
        for (const purpose of ['available', 'pending', 'reserve'] as const) {
          await this.ledger.ensureAccount(client, {
            ownerType: 'organization',
            ownerId: orgId,
            purpose,
            currency: 'GHS',
            livemode: true,
            normalBalance: 'credit',
            allowNegative: false,
            name: `${org.display_name as string} (live ${purpose})`,
          });
        }
      }

      await client.query(
        `INSERT INTO audit_logs
           (actor_type, actor_id, organization_id, action, entity_type, entity_id, before, after, ip, user_agent)
         VALUES ('user', $1, $2, $3, 'organization', $2, $4::jsonb, $5::jsonb, $6::inet, $7)`,
        [
          reviewer.userId,
          orgId,
          body.decision === 'approved' ? 'kyc.approved' : 'kyc.rejected',
          JSON.stringify({ kycStatus: prevKyc, orgStatus: prevOrgStatus }),
          JSON.stringify({
            kycStatus: body.decision,
            orgStatus: nextOrgStatus,
            notes: body.notes ?? null,
          }),
          req.ip ?? null,
          req.headers['user-agent'] ?? null,
        ],
      );

      return {
        organizationId: orgId,
        kycStatus: body.decision,
        organizationStatus: nextOrgStatus,
      };
    });
  }
}
