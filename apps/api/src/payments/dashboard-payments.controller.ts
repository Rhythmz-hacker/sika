import {
  Body,
  Controller,
  Inject,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { OrgMemberGuard, RequireOrgRoles } from '../organizations/org-member.guard.js';
import { PaymentsService } from './payments.service.js';

@Controller('v1/organizations/:orgId/payments')
@UseGuards(JwtAuthGuard, OrgMemberGuard)
export class DashboardPaymentsController {
  constructor(@Inject(PaymentsService) private readonly payments: PaymentsService) {}

  @Post(':reference/refunds')
  @RequireOrgRoles('owner', 'admin', 'finance', 'support')
  refund(
    @Param('orgId') orgId: string,
    @Param('reference') reference: string,
    @Query('livemode') livemode: string | undefined,
    @Body() body: { amountMinor?: number | string; reason?: string },
  ) {
    return this.payments.refundPayment(
      {
        organizationId: orgId,
        livemode: livemode === 'true',
        apiKeyId: 'dashboard',
        scopes: ['refunds:write'],
      },
      reference,
      body ?? {},
    );
  }
}
