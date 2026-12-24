import { Body, Controller, Get, HttpCode, Inject, Post, Query, UseGuards } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser, JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { ConsoleService } from './console.service.js';

@Controller('v1/console')
@UseGuards(JwtAuthGuard)
export class ConsoleController {
  constructor(@Inject(ConsoleService) private readonly consoleService: ConsoleService) {}

  @Get('overview')
  getOverview(@CurrentUser() user: AuthenticatedUser, @Query('orgId') orgId?: string) {
    return this.consoleService.getOverview(user.userId, orgId);
  }

  @Post('apps')
  createApp(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { orgId: string; name: string; description?: string; webhookUrl?: string },
  ) {
    return this.consoleService.createApp(user.userId, body.orgId, body);
  }

  @Post('sandbox/simulate')
  @HttpCode(200)
  simulate(
    @CurrentUser() user: AuthenticatedUser,
    @Body()
    body: {
      orgId: string;
      paymentReference: string;
      outcome: 'approve' | 'decline' | 'timeout' | 'late_callback';
    },
  ) {
    return this.consoleService.simulateSandboxPayment(user.userId, body);
  }

  @Post('take-live')
  takeProjectLive(
    @CurrentUser() user: AuthenticatedUser,
    @Body()
    body: {
      developerOrgId: string;
      businessName: string;
      ownerFullName: string;
      ownerEmail: string;
      ownerPhone: string;
    },
  ) {
    return this.consoleService.takeProjectLive(user.userId, body);
  }
}
