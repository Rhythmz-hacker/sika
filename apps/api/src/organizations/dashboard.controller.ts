import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser, JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { DashboardService } from './dashboard.service.js';
import { OrgMemberGuard, RequireOrgRoles } from './org-member.guard.js';

@Controller('v1/organizations/:orgId')
@UseGuards(JwtAuthGuard, OrgMemberGuard)
export class DashboardController {
  constructor(@Inject(DashboardService) private readonly dashboard: DashboardService) {}

  @Get('dashboard')
  @RequireOrgRoles('owner', 'admin', 'finance', 'support', 'viewer')
  getSummary(
    @Param('orgId') orgId: string,
    @Query('livemode') livemode?: string,
    @Query('days') days?: string,
  ) {
    const parsedDays = days === '7' ? 7 : days === '90' ? 90 : 30;
    return this.dashboard.getSummary(orgId, livemode === 'true', parsedDays);
  }

  @Get('payments')
  listPayments(@Param('orgId') orgId: string, @Query('livemode') livemode?: string) {
    return this.dashboard.listPayments(orgId, livemode === 'true');
  }

  @Get('payments/:reference')
  getPaymentDetail(
    @Param('orgId') orgId: string,
    @Param('reference') reference: string,
    @Query('livemode') livemode?: string,
  ) {
    return this.dashboard.getPaymentDetail(orgId, livemode === 'true', reference);
  }

  @Get('payouts')
  @RequireOrgRoles('owner', 'admin', 'finance', 'support', 'viewer')
  listPayouts(@Param('orgId') orgId: string) {
    return this.dashboard.listPayouts(orgId);
  }

  @Post('payouts')
  @RequireOrgRoles('owner', 'admin', 'finance')
  requestPayout(
    @Param('orgId') orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { settlementAccountId: string; amountMinor: number | string },
  ) {
    return this.dashboard.requestPayout(orgId, user.userId, body);
  }

  @Get('payment-links')
  listPaymentLinks(@Param('orgId') orgId: string, @Query('livemode') livemode?: string) {
    return this.dashboard.listPaymentLinks(orgId, livemode === 'true');
  }

  @Post('payment-links')
  @RequireOrgRoles('owner', 'admin', 'developer', 'finance')
  createPaymentLink(
    @Param('orgId') orgId: string,
    @Query('livemode') livemode: string | undefined,
    @Body()
    body: { title: string; description?: string; amountMinor?: number | string; slug?: string },
  ) {
    return this.dashboard.createPaymentLink(orgId, livemode === 'true', body);
  }

  @Get('events')
  listEvents(@Param('orgId') orgId: string, @Query('livemode') livemode?: string) {
    return this.dashboard.listEvents(orgId, livemode === 'true');
  }

  @Get('members')
  listMembers(@Param('orgId') orgId: string) {
    return this.dashboard.listMembers(orgId);
  }

  @Post('members/invite')
  @RequireOrgRoles('owner', 'admin')
  inviteMember(
    @Param('orgId') orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body()
    body: {
      email?: string;
      phone?: string;
      role: 'admin' | 'developer' | 'finance' | 'support' | 'viewer';
    },
  ) {
    return this.dashboard.inviteMember(orgId, user.userId, body);
  }

  @Delete('members/:memberUserId')
  @HttpCode(204)
  @RequireOrgRoles('owner', 'admin')
  async removeMember(
    @Param('orgId') orgId: string,
    @Param('memberUserId') memberUserId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.dashboard.removeMember(orgId, user.userId, memberUserId);
  }
}
