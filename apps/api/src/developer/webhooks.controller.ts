import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { OrgMemberGuard, RequireOrgRoles } from '../organizations/org-member.guard.js';
import { WebhooksService } from './webhooks.service.js';

@Controller('v1/organizations/:orgId')
@UseGuards(JwtAuthGuard, OrgMemberGuard)
export class WebhooksController {
  constructor(@Inject(WebhooksService) private readonly webhooks: WebhooksService) {}

  @Post('webhook-endpoints')
  @RequireOrgRoles('owner', 'admin', 'developer')
  createEndpoint(
    @Param('orgId') orgId: string,
    @Body() body: { url: string; livemode?: boolean; eventTypes?: string[] },
  ) {
    return this.webhooks.createEndpoint(orgId, {
      url: body.url,
      livemode: Boolean(body.livemode),
      eventTypes: body.eventTypes,
    });
  }

  @Get('webhook-endpoints')
  @RequireOrgRoles('owner', 'admin', 'developer', 'viewer')
  listEndpoints(@Param('orgId') orgId: string) {
    return this.webhooks.listEndpoints(orgId);
  }

  @Post('events/:eventId/resend')
  @HttpCode(200)
  @RequireOrgRoles('owner', 'admin', 'developer')
  resendEvent(@Param('orgId') orgId: string, @Param('eventId') eventId: string) {
    return this.webhooks.resendEvent(orgId, eventId);
  }

  @Post('webhook-endpoints/:endpointId/test')
  @HttpCode(200)
  @RequireOrgRoles('owner', 'admin', 'developer')
  sendTestWebhook(
    @Param('orgId') orgId: string,
    @Param('endpointId') endpointId: string,
  ) {
    return this.webhooks.sendTestWebhook(orgId, endpointId);
  }
}
