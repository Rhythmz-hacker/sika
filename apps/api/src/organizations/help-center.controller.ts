import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  UploadedFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AnyFilesInterceptor, FileInterceptor } from '@nestjs/platform-express';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser, JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { HelpCenterService } from './help-center.service.js';
import { OrgMemberGuard, RequireOrgRoles } from './org-member.guard.js';

@Controller('v1/organizations/:orgId')
@UseGuards(JwtAuthGuard, OrgMemberGuard)
export class HelpCenterController {
  constructor(@Inject(HelpCenterService) private readonly help: HelpCenterService) {}

  @Get('help/articles')
  @RequireOrgRoles('owner', 'admin', 'finance', 'support', 'viewer', 'developer')
  articles(@Query('context') context?: string, @Query('q') q?: string) {
    return this.help.listArticles(context, q);
  }

  @Get('payments/:reference/explain-failure')
  @RequireOrgRoles('owner', 'admin', 'finance', 'support', 'viewer')
  explainFailure(@Param('orgId') orgId: string, @Param('reference') reference: string) {
    return this.help.explainPaymentFailure(orgId, reference);
  }

  @Post('payments/:reference/dispute')
  @HttpCode(201)
  @RequireOrgRoles('owner', 'admin', 'finance', 'support')
  @UseInterceptors(AnyFilesInterceptor({ limits: { files: 5, fileSize: 10 * 1024 * 1024 } }))
  raiseDispute(
    @Param('orgId') orgId: string,
    @Param('reference') reference: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { reason?: string },
    @UploadedFiles() files?: Array<{ buffer: Buffer; originalname: string; mimetype: string }>,
  ) {
    return this.help.raiseDisputeWithEvidence(
      orgId,
      reference,
      user.userId,
      body.reason ?? '',
      files ?? [],
    );
  }

  @Get('payments/:reference/dispute-evidence')
  @RequireOrgRoles('owner', 'admin', 'finance', 'support', 'viewer')
  disputeEvidenceUrl(
    @Param('orgId') orgId: string,
    @Param('reference') reference: string,
    @Query('key') key: string,
  ) {
    return this.help.getDisputeEvidenceDownloadUrl(orgId, reference, key ?? '');
  }

  @Get('payout-tracker')
  @RequireOrgRoles('owner', 'admin', 'finance', 'support', 'viewer')
  payoutTracker(@Param('orgId') orgId: string, @Query('livemode') livemode?: string) {
    return this.help.getPayoutTracker(orgId, livemode === 'true');
  }

  @Get('help/tickets')
  @RequireOrgRoles('owner', 'admin', 'finance', 'support', 'viewer')
  listTickets(@Param('orgId') orgId: string) {
    return this.help.listTickets(orgId);
  }

  @Get('help/tickets/:ticketId')
  @RequireOrgRoles('owner', 'admin', 'finance', 'support', 'viewer')
  getTicket(@Param('orgId') orgId: string, @Param('ticketId') ticketId: string) {
    return this.help.getTicketDetail(orgId, ticketId);
  }

  @Post('help/tickets')
  @HttpCode(201)
  @RequireOrgRoles('owner', 'admin', 'finance', 'support')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  createTicket(
    @Param('orgId') orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body()
    body: {
      category?: string;
      subject: string;
      description: string;
      paymentReference?: string;
      priority?: string;
    },
    @UploadedFile() file?: { buffer: Buffer; originalname: string; mimetype: string },
  ) {
    return this.help.createTicket(orgId, user.userId, body, file);
  }

  @Post('help/tickets/:ticketId/reply')
  @HttpCode(201)
  @RequireOrgRoles('owner', 'admin', 'finance', 'support')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  replyTicket(
    @Param('orgId') orgId: string,
    @Param('ticketId') ticketId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { body: string },
    @UploadedFile() file?: { buffer: Buffer; originalname: string; mimetype: string },
  ) {
    return this.help.replyTicket(orgId, ticketId, user.userId, body.body, file);
  }

  @Post('help/tickets/:ticketId/rate')
  @HttpCode(200)
  @RequireOrgRoles('owner', 'admin', 'finance', 'support')
  rateTicket(
    @Param('orgId') orgId: string,
    @Param('ticketId') ticketId: string,
    @Body() body: { rating: number; comment?: string },
  ) {
    return this.help.rateTicket(orgId, ticketId, Number(body.rating), body.comment);
  }

  @Get('integration-health')
  @RequireOrgRoles('owner', 'admin', 'finance', 'support', 'viewer')
  integrationHealth(@Param('orgId') orgId: string, @Query('livemode') livemode?: string) {
    return this.help.getMerchantIntegrationHealth(orgId, livemode === 'true');
  }
}
