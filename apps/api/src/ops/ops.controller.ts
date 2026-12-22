import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type pg from 'pg';
import type { Request } from 'express';
import { LedgerService, withTransaction } from '@sika/ledger';
import type { CurrencyCode } from '@sika/shared';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser, JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { PG_POOL } from '../database/database.module.js';
import { OpsService } from './ops.service.js';
import { PlatformRoleGuard, RequirePlatformRoles } from './platform-role.guard.js';

@Controller('v1/ops')
@UseGuards(JwtAuthGuard, PlatformRoleGuard)
export class OpsController {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(OpsService) private readonly ops: OpsService,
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

  @Get('providers/health')
  @RequirePlatformRoles('risk_analyst', 'finance_ops', 'ops_admin', 'super_admin')
  getProviderHealth() {
    return this.ops.getProviderHealth();
  }

  @Get('routing-rules')
  @RequirePlatformRoles('risk_analyst', 'finance_ops', 'ops_admin', 'super_admin')
  listRoutingRules() {
    return this.ops.listRoutingRules();
  }

  @Patch('routing-rules/:ruleId')
  @RequirePlatformRoles('ops_admin', 'super_admin')
  updateRoutingRule(
    @Param('ruleId') ruleId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { priority?: number; trafficPercent?: number; active?: boolean },
    @Req() req: Request,
  ) {
    return this.ops.updateRoutingRule(
      ruleId,
      actor.userId,
      body,
      req.ip,
      req.headers['user-agent'],
    );
  }

  @Get('review-cases')
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  listReviewCases(@Query('status') status?: string) {
    return this.ops.listReviewCases(status ?? 'open');
  }

  @Post('review-cases/:caseId/decide')
  @HttpCode(200)
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  decideReviewCase(
    @Param('caseId') caseId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { decision: 'approved' | 'blocked' | 'escalated'; note?: string },
    @Req() req: Request,
  ) {
    return this.ops.decideReviewCase(
      caseId,
      actor.userId,
      body.decision,
      body.note,
      req.ip,
      req.headers['user-agent'],
    );
  }

  @Get('reconciliation/runs')
  @RequirePlatformRoles('finance_ops', 'ops_admin', 'super_admin')
  listReconRuns() {
    return this.ops.listReconRuns();
  }

  @Get('reconciliation/runs/:runId/items')
  @RequirePlatformRoles('finance_ops', 'ops_admin', 'super_admin')
  getReconItems(@Param('runId') runId: string) {
    return this.ops.getReconItems(runId);
  }

  @Post('reconciliation/runs')
  @RequirePlatformRoles('finance_ops', 'ops_admin', 'super_admin')
  runReconciliation(
    @CurrentUser() actor: AuthenticatedUser,
    @Body()
    body: {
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
    @Req() req: Request,
  ) {
    return this.ops.runReconciliation(
      actor.userId,
      body,
      req.ip,
      req.headers['user-agent'],
    );
  }

  @Post('reconciliation/items/:itemId/resolve')
  @HttpCode(200)
  @RequirePlatformRoles('finance_ops', 'ops_admin', 'super_admin')
  resolveReconItem(
    @Param('itemId') itemId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { resolution: 'manual_fixed' | 'written_off' | 'escalated'; note?: string },
    @Req() req: Request,
  ) {
    return this.ops.resolveReconItem(
      itemId,
      actor.userId,
      body.resolution,
      body.note,
      req.ip,
      req.headers['user-agent'],
    );
  }

  @Get('settlements')
  @RequirePlatformRoles('finance_ops', 'ops_admin', 'super_admin')
  listSettlementsAndPayouts() {
    return this.ops.listSettlementsAndPayouts();
  }

  @Post('settlements/run')
  @RequirePlatformRoles('finance_ops', 'ops_admin', 'super_admin')
  runSettlementBatch(
    @CurrentUser() actor: AuthenticatedUser,
    @Body()
    body: {
      organizationId: string;
      currency?: CurrencyCode;
      livemode?: boolean;
      periodStart: string;
      periodEnd: string;
    },
    @Req() req: Request,
  ) {
    return this.ops.runSettlementBatch(
      actor.userId,
      body,
      req.ip,
      req.headers['user-agent'],
    );
  }

  @Post('settlements/:batchId/release')
  @HttpCode(200)
  @RequirePlatformRoles('finance_ops', 'ops_admin', 'super_admin')
  releaseHeldSettlement(
    @Param('batchId') batchId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { livemode?: boolean },
    @Req() req: Request,
  ) {
    return this.ops.releaseHeldSettlement(
      batchId,
      actor.userId,
      body?.livemode ?? true,
      req.ip,
      req.headers['user-agent'],
    );
  }

  @Post('payouts/:payoutId/approve')
  @HttpCode(200)
  @RequirePlatformRoles('finance_ops', 'ops_admin', 'super_admin')
  approvePayout(
    @Param('payoutId') payoutId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.ops.approvePayout(
      payoutId,
      actor.userId,
      req.ip,
      req.headers['user-agent'],
    );
  }

  @Post('payouts/:payoutId/send')
  @HttpCode(200)
  @RequirePlatformRoles('finance_ops', 'ops_admin', 'super_admin')
  sendPayout(
    @Param('payoutId') payoutId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { livemode?: boolean },
    @Req() req: Request,
  ) {
    return this.ops.sendPayout(
      payoutId,
      actor.userId,
      body?.livemode ?? true,
      req.ip,
      req.headers['user-agent'],
    );
  }

  @Post('payouts/:payoutId/paid')
  @HttpCode(200)
  @RequirePlatformRoles('finance_ops', 'ops_admin', 'super_admin')
  markPayoutPaid(
    @Param('payoutId') payoutId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { livemode?: boolean },
    @Req() req: Request,
  ) {
    return this.ops.markPayoutPaid(
      payoutId,
      actor.userId,
      body?.livemode ?? true,
      req.ip,
      req.headers['user-agent'],
    );
  }

  @Post('payouts/:payoutId/fail-or-return')
  @HttpCode(200)
  @RequirePlatformRoles('finance_ops', 'ops_admin', 'super_admin')
  failOrReturnPayout(
    @Param('payoutId') payoutId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { status: 'failed' | 'returned'; reason?: string; livemode?: boolean },
    @Req() req: Request,
  ) {
    return this.ops.failOrReturnPayout(
      payoutId,
      actor.userId,
      body.status,
      body.reason,
      body.livemode ?? true,
      req.ip,
      req.headers['user-agent'],
    );
  }

  @Post('pool-check')
  @RequirePlatformRoles('finance_ops', 'ops_admin', 'super_admin')
  runDailyPoolCheck(
    @CurrentUser() actor: AuthenticatedUser,
    @Body()
    body: {
      currency?: CurrencyCode;
      livemode?: boolean;
      bankBalanceMinor: number | string;
      inTransitMinor?: number | string;
    },
    @Req() req: Request,
  ) {
    return this.ops.runDailyPoolCheck(
      actor.userId,
      body,
      req.ip,
      req.headers['user-agent'],
    );
  }

  @Post('pool-check/clear')
  @HttpCode(200)
  @RequirePlatformRoles('ops_admin', 'super_admin')
  clearPoolDiscrepancy(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { note: string },
    @Req() req: Request,
  ) {
    return this.ops.clearPoolDiscrepancy(
      actor.userId,
      body.note,
      req.ip,
      req.headers['user-agent'],
    );
  }

  @Post('users/:userId/suspend')
  @HttpCode(200)
  @RequirePlatformRoles('ops_admin', 'super_admin')
  suspendUser(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('userId') userId: string,
    @Body() body: { reason?: string },
    @Req() req: Request,
  ) {
    return this.ops.suspendUser(
      actor.userId,
      userId,
      body.reason ?? 'Suspended by ops',
      req.ip,
      req.headers['user-agent'],
    );
  }

  @Get('staging-otps')
  @RequirePlatformRoles('super_admin')
  getStagingOtp(
    @CurrentUser() actor: AuthenticatedUser,
    @Query('destination') destination: string,
    @Req() req: Request,
  ) {
    return this.ops.getStagingOtpCode(
      actor.userId,
      destination,
      req.ip,
      req.headers['user-agent'],
    );
  }
}
