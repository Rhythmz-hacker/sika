import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser, JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { MAX_KYC_FILE_BYTES } from '../storage/storage.service.js';
import { OrgMemberGuard, RequireOrgRoles } from './org-member.guard.js';
import { OrganizationsService } from './organizations.service.js';

@Controller('v1')
@UseGuards(JwtAuthGuard)
export class OrganizationsController {
  constructor(
    @Inject(OrganizationsService) private readonly orgsService: OrganizationsService,
  ) {}

  @Post('users/me/ghana-card')
  @HttpCode(200)
  setGhanaCard(@CurrentUser() user: AuthenticatedUser, @Body() body: { ghanaCardNumber: string }) {
    return this.orgsService.setUserGhanaCard(user.userId, body.ghanaCardNumber);
  }

  @Post('organizations')
  createOrganization(
    @CurrentUser() user: AuthenticatedUser,
    @Body()
    body: {
      type: 'merchant' | 'developer' | 'reseller';
      displayName: string;
      legalName?: string;
      category?: string;
      supportPhone?: string;
      supportEmail?: string;
    },
  ) {
    return this.orgsService.createOrganization(user.userId, body);
  }

  @Get('organizations')
  listOrganizations(@CurrentUser() user: AuthenticatedUser) {
    return this.orgsService.listForUser(user.userId);
  }

  @Get('organizations/:orgId')
  @UseGuards(OrgMemberGuard)
  getOrganization(@Param('orgId') orgId: string) {
    return this.orgsService.getOrganization(orgId);
  }

  @Post('organizations/:orgId/business-profile')
  @HttpCode(200)
  @UseGuards(OrgMemberGuard)
  @RequireOrgRoles('owner', 'admin')
  upsertBusinessProfile(
    @Param('orgId') orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body()
    body: {
      businessType: 'sole_trader' | 'partnership' | 'limited_company' | 'ngo_or_church' | 'public_body';
      registrationNumber?: string;
      tin?: string;
      registeredAddress?: string;
      city?: string;
      region?: string;
      websiteUrl?: string;
      expectedMonthlyVolumeMinor?: number | string;
      developerUseCase?: string;
      acceptTermsVersion?: string;
    },
    @Req() req: Request,
  ) {
    return this.orgsService.upsertBusinessProfile(orgId, user.userId, body, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('organizations/:orgId/settlement-accounts')
  @UseGuards(OrgMemberGuard)
  @RequireOrgRoles('owner', 'admin', 'finance')
  addSettlementAccount(
    @Param('orgId') orgId: string,
    @Body()
    body: {
      kind: 'bank' | 'mobile_money';
      bankCode?: string;
      rail?: 'mtn_momo' | 'telecel_cash' | 'at_money';
      accountNumber: string;
      isDefault?: boolean;
      payoutFrequency?: 'daily' | 'weekly' | 'manual';
    },
  ) {
    return this.orgsService.addSettlementAccount(orgId, body);
  }

  @Post('organizations/:orgId/kyc-documents')
  @UseGuards(OrgMemberGuard)
  @RequireOrgRoles('owner', 'admin')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_KYC_FILE_BYTES },
    }),
  )
  uploadKycDocument(
    @Param('orgId') orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body()
    body: {
      docType:
        | 'ghana_card_front'
        | 'ghana_card_back'
        | 'selfie'
        | 'business_registration'
        | 'tin_certificate'
        | 'proof_of_address'
        | 'board_resolution'
        | 'other';
    },
  ) {
    if (!file) {
      throw new BadRequestException('file is required');
    }
    return this.orgsService.uploadKycDocument(orgId, user.userId, body.docType, file.buffer);
  }

  @Get('organizations/:orgId/kyc-documents/:docId/url')
  @UseGuards(OrgMemberGuard)
  @RequireOrgRoles('owner', 'admin')
  getKycDocumentUrl(@Param('orgId') orgId: string, @Param('docId') docId: string) {
    return this.orgsService.getKycDocumentSignedUrl(orgId, docId);
  }

  @Post('organizations/:orgId/submit-kyc')
  @HttpCode(200)
  @UseGuards(OrgMemberGuard)
  @RequireOrgRoles('owner', 'admin')
  submitKyc(@Param('orgId') orgId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.orgsService.submitForKycReview(orgId, user.userId);
  }

  @Get('organizations/:orgId/balances')
  @UseGuards(OrgMemberGuard)
  getBalances(@Param('orgId') orgId: string, @Query('livemode') livemode?: string) {
    return this.orgsService.getBalances(orgId, livemode === 'true');
  }
}
