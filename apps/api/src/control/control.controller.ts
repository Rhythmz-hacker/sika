import {
  Body,
  Controller,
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
import { PlatformRoleGuard, RequirePlatformRoles } from '../ops/platform-role.guard.js';
import { ControlService } from './control.service.js';

@Controller('v1/control')
@UseGuards(JwtAuthGuard, PlatformRoleGuard)
export class ControlController {
  constructor(@Inject(ControlService) private readonly control: ControlService) {}

  @Get('me')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  me(@CurrentUser() user: AuthenticatedUser) {
    return {
      userId: user.userId,
      platformRole: user.platformRole,
    };
  }

  @Get('search')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  search(@Query('q') q: string, @CurrentUser() user: AuthenticatedUser) {
    return this.control.globalSearch(q ?? '', user.platformRole);
  }

  @Get('home')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  home(@Query('days') days?: string) {
    const parsed = days === '7' ? 7 : days === '90' ? 90 : 30;
    return this.control.getHome(parsed);
  }

  @Get('merchants')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  listMerchants(@Query('status') status?: string) {
    return this.control.listMerchants(status);
  }

  @Get('merchants/:orgId')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  getMerchant(@Param('orgId') orgId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.control.getMerchantProfile(orgId, user.platformRole);
  }

  @Post('merchants/:orgId/status')
  @HttpCode(200)
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  updateMerchantStatus(
    @Param('orgId') orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { status: 'live' | 'restricted' | 'suspended'; reason: string },
  ) {
    return this.control.updateMerchantStatus(orgId, user.userId, body);
  }

  @Get('kyc-queue')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  kycQueue(@Query('status') status?: string) {
    return this.control.getKycQueue(status);
  }

  @Post('kyc-documents/:docId/decision')
  @HttpCode(200)
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  decideKycDoc(
    @Param('docId') docId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { decision: 'approved' | 'rejected' | 'request_more'; reason?: string },
  ) {
    return this.control.decideKycDocument(docId, user.userId, body);
  }

  @Post('organizations/:orgId/kyc-decision')
  @HttpCode(200)
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  decideOrgKyc(
    @Param('orgId') orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { decision: 'approved' | 'rejected'; notes?: string },
  ) {
    return this.control.decideOrganizationKyc(orgId, user.userId, body);
  }

  @Get('developers')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  developersAndPartners() {
    return this.control.listDevelopersAndPartners();
  }

  @Post('go-live-requests/:linkId/tech-decision')
  @HttpCode(200)
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  decideDevTech(
    @Param('linkId') linkId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { decision: 'active' | 'revoked'; notes?: string },
  ) {
    return this.control.decideDeveloperTechCheck(linkId, user.userId, body);
  }

  @Post('partners/:orgId/decision')
  @HttpCode(200)
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  decidePartner(
    @Param('orgId') orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { decision: 'approved' | 'rejected'; notes?: string },
  ) {
    return this.control.decideOrganizationKyc(orgId, user.userId, body);
  }

  @Post('kyc-documents/check-expiring')
  @HttpCode(200)
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  checkExpiringDocs() {
    return this.control.sendExpiringDocumentReminders();
  }

  @Post('staff/invite')
  @RequirePlatformRoles('super_admin')
  inviteStaff(
    @CurrentUser() user: AuthenticatedUser,
    @Body()
    body: {
      fullName: string;
      email: string;
      phone: string;
      role: 'support' | 'risk_analyst' | 'finance' | 'ops_admin' | 'super_admin';
    },
  ) {
    return this.control.inviteStaff(user.userId, body);
  }
}
