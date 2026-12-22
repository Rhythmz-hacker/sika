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
import { ControlFinanceService } from './control-finance.service.js';
import { ControlService } from './control.service.js';
import { ControlTransactionsService } from './control-transactions.service.js';

@Controller('v1/control')
@UseGuards(JwtAuthGuard, PlatformRoleGuard)
export class ControlController {
  constructor(
    @Inject(ControlService) private readonly control: ControlService,
    @Inject(ControlTransactionsService) private readonly txns: ControlTransactionsService,
    @Inject(ControlFinanceService) private readonly finance: ControlFinanceService,
  ) {}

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
  @RequirePlatformRoles('super_admin')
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

  // ---- Step 4: Transactions ----
  @Get('transactions/payments')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  listTxnPayments(
    @Query('status') status?: string,
    @Query('rail') rail?: string,
    @Query('livemode') livemode?: string,
    @Query('q') q?: string,
  ) {
    return this.txns.listPayments({ status, rail, livemode, q });
  }

  @Get('transactions/payments/:id')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  getTxnPaymentTimeline(@Param('id') id: string) {
    return this.txns.getPaymentTimeline(id);
  }

  @Post('transactions/payments/:id/query-provider')
  @HttpCode(200)
  @RequirePlatformRoles('ops_admin', 'super_admin')
  queryStuckPayment(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { reason?: string },
  ) {
    return this.txns.queryStuckPayment(id, user.userId, body?.reason);
  }

  @Get('transactions/other')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  listOtherTxns() {
    return this.txns.listOtherTransactions();
  }

  // ---- Step 5: Finance (maker-checker & role-gated) ----
  @Get('finance/settlements')
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
  listSettlements() {
    return this.finance.listSettlements();
  }

  @Post('finance/settlements/:batchId/hold')
  @HttpCode(200)
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
  holdSettlement(
    @Param('batchId') batchId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { reason: string },
  ) {
    return this.finance.holdOrReleaseSettlement(batchId, user.userId, 'hold', body.reason);
  }

  @Post('finance/settlements/:batchId/release')
  @HttpCode(200)
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
  releaseSettlement(
    @Param('batchId') batchId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { reason: string },
  ) {
    return this.finance.holdOrReleaseSettlement(batchId, user.userId, 'release', body.reason);
  }

  @Get('finance/payouts')
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
  listFinancePayouts() {
    return this.finance.listPayouts();
  }

  @Post('finance/payouts/:payoutId/approve')
  @HttpCode(200)
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
  approveFinancePayout(
    @Param('payoutId') payoutId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { reason: string },
  ) {
    return this.finance.approvePayout(payoutId, user.userId, body.reason);
  }

  @Get('finance/pool')
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
  getPoolStatus() {
    return this.finance.getPoolStatus();
  }

  @Post('finance/pool/clear-freeze')
  @HttpCode(200)
  @RequirePlatformRoles('ops_admin', 'super_admin')
  clearPoolFreeze(@CurrentUser() user: AuthenticatedUser, @Body() body: { reason: string }) {
    return this.finance.clearPoolFreeze(user.userId, body.reason);
  }

  @Get('finance/reconciliation')
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
  getRecon() {
    return this.finance.getReconciliation();
  }

  @Post('finance/reconciliation/items/:itemId/resolve')
  @HttpCode(200)
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
  resolveReconItem(
    @Param('itemId') itemId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { resolution: 'ignored' | 'adjusted' | 'escalated'; note: string },
  ) {
    return this.finance.resolveReconciliationItem(itemId, user.userId, body.resolution, body.note);
  }

  @Get('finance/ledger')
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
  getLedgerExplorer() {
    return this.finance.getLedgerExplorer();
  }

  @Post('finance/ledger/adjustments')
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
  requestLedgerAdjustment(
    @CurrentUser() user: AuthenticatedUser,
    @Body()
    body: {
      debitAccountId: string;
      creditAccountId: string;
      amountMinor: number;
      currency?: string;
      reason: string;
    },
  ) {
    return this.finance.requestLedgerAdjustment(user.userId, body);
  }

  @Post('finance/ledger/adjustments/:id/decide')
  @HttpCode(200)
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
  decideLedgerAdjustment(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { decision: 'approved' | 'rejected'; reason: string },
  ) {
    return this.finance.decideLedgerAdjustment(id, user.userId, body);
  }
}
