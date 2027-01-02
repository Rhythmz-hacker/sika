import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import type { CurrencyCode } from '@sika/shared';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser, JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { OpsService } from '../ops/ops.service.js';
import { PlatformRoleGuard, RequirePlatformRoles } from '../ops/platform-role.guard.js';
import { ControlFinanceService } from './control-finance.service.js';
import { ControlOpsSysService } from './control-ops-sys.service.js';
import { ControlRiskService } from './control-risk.service.js';
import { ControlService } from './control.service.js';
import { ControlStaffService } from './control-staff.service.js';
import { ControlStep11Service } from './control-step11.service.js';
import { ControlTransactionsService } from './control-transactions.service.js';
import { ControlWalletsSusuService } from './control-wallets-susu.service.js';

@Controller('v1/control')
@UseGuards(JwtAuthGuard, PlatformRoleGuard)
export class ControlController {
  constructor(
    @Inject(ControlService) private readonly control: ControlService,
    @Inject(ControlTransactionsService) private readonly txns: ControlTransactionsService,
    @Inject(ControlFinanceService) private readonly finance: ControlFinanceService,
    @Inject(ControlRiskService) private readonly risk: ControlRiskService,
    @Inject(ControlWalletsSusuService) private readonly walletsSusu: ControlWalletsSusuService,
    @Inject(ControlOpsSysService) private readonly opsSys: ControlOpsSysService,
    @Inject(ControlStaffService) private readonly staff: ControlStaffService,
    @Inject(ControlStep11Service) private readonly step11: ControlStep11Service,
    @Inject(OpsService) private readonly ops: OpsService,
  ) {}

  @Get('me')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  me(@CurrentUser() user: AuthenticatedUser) {
    return {
      userId: user.userId,
      platformRole: user.platformRole,
      platformRoles: user.platformRoles ?? [user.platformRole],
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
  listOtherTxns(@CurrentUser() user: AuthenticatedUser) {
    return this.txns.listOtherTransactions(user.platformRole === 'support');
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
  @RequirePlatformRoles('support', 'finance', 'ops_admin', 'super_admin')
  getLedgerExplorer(@CurrentUser() user: AuthenticatedUser) {
    return this.finance.getLedgerExplorer(user.platformRole === 'support');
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

  // ---- Step 6: Risk & Compliance ----
  @Get('risk')
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  getRiskOverview() {
    return this.risk.getRiskOverview();
  }

  @Post('risk/cases/:caseId/decide')
  @HttpCode(200)
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  decideRiskCase(
    @Param('caseId') caseId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { decision: 'approved' | 'rejected' | 'escalated'; reason: string },
  ) {
    return this.risk.decideReviewCase(caseId, user.userId, body.decision, body.reason);
  }

  @Patch('risk/rules/:ruleId')
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  updateRiskRule(
    @Param('ruleId') ruleId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { active?: boolean; weight?: number; reason: string },
  ) {
    return this.risk.updateRiskRule(ruleId, user.userId, body);
  }

  @Post('risk/blocklist')
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  addBlocklist(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { kind: string; valueHash: string; reason: string; expiresAt?: string },
  ) {
    return this.risk.addBlocklistEntry(user.userId, body);
  }

  @Delete('risk/blocklist/:entryId')
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  removeBlocklist(
    @Param('entryId') entryId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { reason: string },
  ) {
    return this.risk.removeBlocklistEntry(entryId, user.userId, body?.reason ?? '');
  }

  @Post('risk/aml')
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  createAmlCase(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { subjectType: string; subjectId?: string; caseType: string; summary: string },
  ) {
    return this.risk.createAmlCase(user.userId, body);
  }

  @Post('risk/aml/:caseId/advance')
  @HttpCode(200)
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  advanceAmlCase(
    @Param('caseId') caseId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { status: 'review' | 'filed'; reason: string },
  ) {
    return this.risk.advanceAmlCase(caseId, user.userId, body.status, body.reason);
  }

  @Post('risk/privacy')
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  createPrivacyRequest(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { userId: string; requestType: 'export' | 'delete'; notes?: string },
  ) {
    return this.risk.createPrivacyRequest(user.userId, body);
  }

  @Post('risk/privacy/:reqId/complete')
  @HttpCode(200)
  @RequirePlatformRoles('ops_admin', 'super_admin')
  completePrivacyRequest(
    @Param('reqId') reqId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { status: 'completed' | 'rejected'; notes: string },
  ) {
    return this.risk.completePrivacyRequest(reqId, user.userId, body.status, body.notes);
  }

  @Post('risk/privacy/:reqId/delete-financial-records')
  @HttpCode(200)
  @RequirePlatformRoles('ops_admin', 'super_admin')
  deleteFinancialRecords(
    @Param('reqId') reqId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { reason: string },
  ) {
    return this.risk.deleteFinancialRecords(reqId, user.userId, body.reason);
  }

  // ---- Step 7: Wallet Users & Susu ----
  @Get('wallet-users')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  listWalletUsers(@CurrentUser() user: AuthenticatedUser) {
    return this.walletsSusu.listWalletUsers(user.platformRole === 'support');
  }

  @Get('wallet-users/:userId')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  getWalletUser(@Param('userId') userId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.walletsSusu.getWalletUserProfile(userId, user.platformRole === 'support');
  }

  @Post('wallet-users/:userId/action')
  @HttpCode(200)
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  walletUserAction(
    @Param('userId') userId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body()
    body: {
      action: 'freeze' | 'unfreeze' | 'change_tier' | 'revoke_sessions' | 'untrust_device';
      reason: string;
      tier?: 'tier_0' | 'tier_1' | 'tier_2';
      deviceId?: string;
    },
  ) {
    return this.walletsSusu.walletUserAction(userId, user.userId, body.action, body);
  }

  @Post('wallet-users/:userId/reset-pin')
  @HttpCode(200)
  @RequirePlatformRoles('ops_admin', 'super_admin')
  resetWalletPin(
    @Param('userId') userId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { reason: string },
  ) {
    return this.walletsSusu.walletUserAction(userId, user.userId, 'reset_pin', body);
  }

  @Get('susu')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  listSusu() {
    return this.walletsSusu.listSusuGroups();
  }

  @Post('susu/:groupId/freeze')
  @HttpCode(200)
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  freezeSusu(
    @Param('groupId') groupId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { freeze: boolean; reason: string },
  ) {
    return this.walletsSusu.freezeSusuGroup(groupId, user.userId, body.freeze, body.reason);
  }

  // ---- Step 8: Providers & Routing, Developer Traffic, System Health ----
  @Get('providers')
  @RequirePlatformRoles('ops_admin', 'super_admin')
  getProviders() {
    return this.opsSys.getProvidersAndRouting();
  }

  @Patch('providers/routing-rules/:ruleId')
  @RequirePlatformRoles('ops_admin', 'super_admin')
  updateRoutingRule(
    @Param('ruleId') ruleId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { priority?: number; trafficPercent?: number; active?: boolean; reason: string },
  ) {
    return this.opsSys.updateRoutingRule(ruleId, user.userId, body);
  }

  @Post('providers/:providerId/breaker')
  @HttpCode(200)
  @RequirePlatformRoles('ops_admin', 'super_admin')
  toggleBreaker(
    @Param('providerId') providerId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { active: boolean; reason: string },
  ) {
    return this.opsSys.toggleCircuitBreaker(providerId, user.userId, body.active, body.reason);
  }

  @Post('providers/:providerId/rails/:rail/breaker/reset')
  @HttpCode(200)
  @RequirePlatformRoles('ops_admin', 'super_admin')
  resetMethodBreaker(
    @Param('providerId') providerId: string,
    @Param('rail') rail: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { reason: string },
  ) {
    return this.opsSys.resetMethodBreaker(providerId, rail, user.userId, body.reason);
  }

  @Get('developers/traffic')
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  getDeveloperTraffic() {
    return this.opsSys.getDeveloperTraffic();
  }

  @Get('system')
  @RequirePlatformRoles('ops_admin', 'super_admin')
  getSystemHealth() {
    return this.opsSys.getSystemHealth();
  }

  // ---- Step 9: Communications, Reports, Pricing, Settings ----
  @Get('communications')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  getCommunications(@CurrentUser() user: AuthenticatedUser) {
    return this.opsSys.getCommunications(user.platformRoles ?? [user.platformRole]);
  }

  @Post('communications/notifications/:id/resend')
  @RequirePlatformRoles('support', 'ops_admin', 'super_admin')
  resendNotification(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: { reason: string },
    @Req() req: Request,
  ) {
    return this.opsSys.resendNotification(id, user.userId, body.reason, req.ip);
  }

  @Post('communications/templates')
  @RequirePlatformRoles('ops_admin', 'super_admin')
  saveTemplate(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { key: string; channel: 'sms' | 'email'; locale?: string; subject?: string; body: string },
  ) {
    return this.opsSys.saveTemplate(user.userId, body);
  }

  @Post('communications/announcements')
  @RequirePlatformRoles('ops_admin', 'super_admin')
  createAnnouncement(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { title: string; body: string; audience?: 'all' | 'merchants' | 'developers' | 'wallets' },
  ) {
    return this.opsSys.createAnnouncement(user.userId, body);
  }

  @Get('reports')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  getReports() {
    return this.opsSys.getReportsSummary();
  }

  @Get('pricing')
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
  getPricing() {
    return this.opsSys.getPricing();
  }

  @Patch('pricing/rules/:ruleId')
  @RequirePlatformRoles('ops_admin', 'super_admin')
  updatePricingRule() {
    return this.opsSys.updatePricingRule();
  }

  @Post('pricing/rules/:ruleId/request')
  @RequirePlatformRoles('ops_admin', 'super_admin')
  requestPricingChange(
    @Param('ruleId') ruleId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { percentBps?: number; fixedMinor?: number; minMinor?: number; capMinor?: number | null; reason: string },
  ) {
    return this.opsSys.requestPricingChange(ruleId, user.userId, body);
  }

  @Post('pricing/requests/:reqId/decide')
  @HttpCode(200)
  @RequirePlatformRoles('ops_admin', 'super_admin')
  decidePricingChange(
    @Param('reqId') reqId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { decision: 'approved' | 'rejected'; reason: string },
  ) {
    return this.opsSys.decidePricingChange(reqId, user.userId, body.decision, body.reason);
  }

  @Get('settings')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  getSettings(@CurrentUser() user: AuthenticatedUser) {
    return this.opsSys.getSettings(user.platformRole, user.userId);
  }

  // ---- Staff & Roles Management (super_admin ONLY) ----
  @Get('settings/staff')
  @RequirePlatformRoles('super_admin')
  listStaffMembers() {
    return this.staff.listStaff();
  }

  @Post('settings/staff/invite')
  @RequirePlatformRoles('super_admin')
  inviteStaffMember(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { fullName: string; email: string; phone: string; roles: string[]; reason: string },
    @Req() req: Request,
  ) {
    return this.staff.inviteStaff(user.userId, body, req.ip);
  }

  @Patch('settings/staff/:userId/roles')
  @RequirePlatformRoles('super_admin')
  changeStaffRoles(
    @Param('userId') userId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { roles: string[]; reason: string },
    @Req() req: Request,
  ) {
    return this.staff.changeStaffRoles(userId, user.userId, body.roles, body.reason, req.ip);
  }

  @Post('settings/staff/role-requests/:reqId/decide')
  @HttpCode(200)
  @RequirePlatformRoles('super_admin')
  decideStaffRoleRequest(
    @Param('reqId') reqId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { decision: 'approved' | 'rejected'; reason: string },
    @Req() req: Request,
  ) {
    return this.staff.decideRoleChangeRequest(reqId, user.userId, body.decision, body.reason, req.ip);
  }

  @Patch('settings/staff/:userId/role')
  @RequirePlatformRoles('super_admin')
  updateStaffRole(
    @Param('userId') userId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { role: 'none' | 'support' | 'risk_analyst' | 'finance' | 'ops_admin' | 'super_admin'; reason: string },
  ) {
    return this.opsSys.updateStaffRole(userId, user.userId, body.role, body.reason);
  }

  @Post('settings/staff/:userId/deactivate')
  @HttpCode(200)
  @RequirePlatformRoles('super_admin')
  deactivateStaff(
    @Param('userId') userId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { reason: string },
    @Req() req: Request,
  ) {
    return this.staff.deactivateStaff(userId, user.userId, body.reason, req.ip);
  }

  @Post('settings/staff/:userId/reactivate')
  @HttpCode(200)
  @RequirePlatformRoles('super_admin')
  reactivateStaff(
    @Param('userId') userId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { reason: string },
    @Req() req: Request,
  ) {
    return this.staff.reactivateStaff(userId, user.userId, body.reason, req.ip);
  }

  @Post('settings/staff/:userId/force-signout')
  @HttpCode(200)
  @RequirePlatformRoles('super_admin')
  forceSignOutStaff(
    @Param('userId') userId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { reason: string },
    @Req() req: Request,
  ) {
    return this.staff.forceSignOutStaff(userId, user.userId, body.reason, req.ip);
  }

  @Post('settings/staff/invites/:inviteId/resend')
  @HttpCode(200)
  @RequirePlatformRoles('super_admin')
  resendStaffInvite(
    @Param('inviteId') inviteId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { reason: string },
    @Req() req: Request,
  ) {
    return this.staff.resendInvite(inviteId, user.userId, body.reason, req.ip);
  }

  @Post('settings/staff/invites/:inviteId/cancel')
  @HttpCode(200)
  @RequirePlatformRoles('super_admin')
  cancelStaffInvite(
    @Param('inviteId') inviteId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { reason: string },
    @Req() req: Request,
  ) {
    return this.staff.cancelInvite(inviteId, user.userId, body.reason, req.ip);
  }

  @Patch('settings/config/:key')
  @RequirePlatformRoles('super_admin')
  updateSetting(
    @Param('key') key: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { value: Record<string, unknown>; reason: string },
  ) {
    return this.opsSys.updatePlatformSetting(key, user.userId, body.value, body.reason);
  }

  @Post('settings/feature-flags')
  @RequirePlatformRoles('super_admin')
  requestFeatureFlag(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { flagKey: string; targetValue: boolean; reason: string },
  ) {
    return this.opsSys.requestFeatureFlag(user.userId, body.flagKey, body.targetValue, body.reason);
  }

  @Post('settings/feature-flags/:id/decide')
  @HttpCode(200)
  @RequirePlatformRoles('super_admin')
  decideFeatureFlag(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { decision: 'approved' | 'rejected'; reason: string },
  ) {
    return this.opsSys.decideFeatureFlag(id, user.userId, body.decision, body.reason);
  }

  // ---- Operational actions migrated from retired /v1/ops ----
  @Post('finance/settlements/run')
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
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
    return this.ops.runSettlementBatch(actor.userId, body, req.ip, req.headers['user-agent']);
  }

  @Post('finance/payouts/:payoutId/send')
  @HttpCode(200)
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
  sendPayout(
    @Param('payoutId') payoutId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { livemode?: boolean },
    @Req() req: Request,
  ) {
    return this.ops.sendPayout(payoutId, actor.userId, body?.livemode ?? true, req.ip, req.headers['user-agent']);
  }

  @Post('finance/payouts/:payoutId/paid')
  @HttpCode(200)
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
  markPayoutPaid(
    @Param('payoutId') payoutId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { livemode?: boolean },
    @Req() req: Request,
  ) {
    return this.ops.markPayoutPaid(payoutId, actor.userId, body?.livemode ?? true, req.ip, req.headers['user-agent']);
  }

  @Post('finance/payouts/:payoutId/fail-or-return')
  @HttpCode(200)
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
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

  @Get('finance/reconciliation/runs/:runId/items')
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
  getReconItems(@Param('runId') runId: string) {
    return this.ops.getReconItems(runId);
  }

  @Post('finance/reconciliation/runs')
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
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
    return this.ops.runReconciliation(actor.userId, body, req.ip, req.headers['user-agent']);
  }

  @Post('finance/pool/check')
  @RequirePlatformRoles('finance', 'ops_admin', 'super_admin')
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
    return this.ops.runDailyPoolCheck(actor.userId, body, req.ip, req.headers['user-agent']);
  }

  @Post('risk/users/:userId/suspend')
  @HttpCode(200)
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  suspendUser(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('userId') userId: string,
    @Body() body: { reason?: string },
    @Req() req: Request,
  ) {
    return this.ops.suspendUser(actor.userId, userId, body.reason ?? 'Suspended by control', req.ip, req.headers['user-agent']);
  }

  @Get('system/staging-otps')
  @RequirePlatformRoles('super_admin')
  getStagingOtp(
    @CurrentUser() actor: AuthenticatedUser,
    @Query('destination') destination: string,
    @Req() req: Request,
  ) {
    return this.ops.getStagingOtpCode(actor.userId, destination, req.ip, req.headers['user-agent']);
  }

  // ---- Step 11A: Customer 360 (Phone-First) ----
  @Get('customers/360')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  customer360(
    @Query('phone') phone: string,
    @Query('reason') reason: 'incoming_call' | 'ticket' | 'investigation' | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.step11.getCustomer360(
      phone ?? '',
      user.userId,
      user.platformRole,
      user.platformRoles ?? [user.platformRole],
      reason ?? 'incoming_call',
    );
  }

  @Post('customers/360/call-log')
  @HttpCode(201)
  @RequirePlatformRoles('support', 'ops_admin', 'super_admin')
  logCustomerCall(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { phone: string; outcome: string; summary: string; paymentId?: string },
  ) {
    return this.step11.logCustomerCall(actor.userId, body);
  }

  @Post('customers/360/risk-note')
  @HttpCode(201)
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  addCustomerRiskNote(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { phone: string; note: string },
  ) {
    return this.step11.addCustomerRiskNote(actor.userId, body);
  }

  @Post('customers/360/watchlist')
  @HttpCode(201)
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  addCustomerToWatchlist(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { phone: string; reason: string },
  ) {
    return this.step11.addCustomerToWatchlist(actor.userId, body);
  }

  @Post('customers/360/tickets')
  @HttpCode(201)
  @RequirePlatformRoles('support', 'ops_admin', 'super_admin')
  openCustomerTicket(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { phone: string; subject: string; description: string; category?: string; paymentId?: string },
  ) {
    return this.step11.openCustomerTicket(actor.userId, body);
  }

  @Post('customers/360/resend-receipt')
  @HttpCode(200)
  @RequirePlatformRoles('support', 'ops_admin', 'super_admin')
  resendCustomerReceipt(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { paymentId: string; email?: string },
  ) {
    return this.step11.resendCustomerReceipt(actor.userId, body);
  }

  // ---- Step 11C: Regulatory Reporting Pack (BoG / FIC) ----
  @Get('regulatory/templates')
  @RequirePlatformRoles('risk_analyst', 'finance', 'ops_admin', 'super_admin')
  listRegulatoryTemplates() {
    return this.step11.listRegulatoryTemplates();
  }

  @Patch('regulatory/templates/:id')
  @RequirePlatformRoles('ops_admin', 'super_admin')
  updateRegulatoryTemplate(
    @Param('id') id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { fieldsConfig?: unknown[]; layoutConfig?: Record<string, unknown>; dueDayOfMonth?: number; active?: boolean },
  ) {
    return this.step11.updateRegulatoryTemplate(id, actor.userId, body);
  }

  @Get('regulatory/reports')
  @RequirePlatformRoles('risk_analyst', 'finance', 'ops_admin', 'super_admin')
  listRegulatoryReports(@CurrentUser() actor: AuthenticatedUser) {
    return this.step11.listRegulatoryReports(actor.platformRoles ?? [actor.platformRole]);
  }

  @Post('regulatory/reports/generate')
  @HttpCode(201)
  @RequirePlatformRoles('risk_analyst', 'finance', 'ops_admin', 'super_admin')
  generateRegulatoryReport(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { templateId: string; periodMonth: string },
  ) {
    return this.step11.generateRegulatoryReport(
      actor.userId,
      actor.platformRoles ?? [actor.platformRole],
      body,
    );
  }

  @Post('regulatory/reports/:id/transition')
  @HttpCode(200)
  @RequirePlatformRoles('risk_analyst', 'finance', 'ops_admin', 'super_admin')
  transitionRegulatoryReport(
    @Param('id') id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { action: 'review' | 'approve' | 'submit'; submissionReference?: string; notes?: string },
  ) {
    return this.step11.transitionRegulatoryReport(
      id,
      actor.userId,
      actor.platformRoles ?? [actor.platformRole],
      body,
    );
  }

  // ---- Step 11D: Status Page Config & Incidents ----
  @Get('status/config')
  @RequirePlatformRoles('support', 'ops_admin', 'super_admin')
  getStatusConfig() {
    return this.step11.getStatusConfig();
  }

  @Patch('status/thresholds/:componentCode')
  @RequirePlatformRoles('ops_admin', 'super_admin')
  updateStatusThreshold(
    @Param('componentCode') componentCode: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { degradedSuccessPct?: number; downSuccessPct?: number; degradedLatencyMs?: number; downLatencyMs?: number },
  ) {
    return this.step11.updateStatusThreshold(componentCode, actor.userId, body);
  }

  @Post('status/incidents')
  @HttpCode(201)
  @RequirePlatformRoles('ops_admin', 'super_admin')
  createStatusIncident(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { title: string; componentCode: string; kind?: 'incident' | 'maintenance'; severity?: 'minor' | 'major' | 'critical'; status?: string; message: string; scheduledFor?: string },
  ) {
    return this.step11.createStatusIncident(actor.userId, body);
  }

  @Patch('status/incidents/:id')
  @RequirePlatformRoles('ops_admin', 'super_admin')
  updateStatusIncident(
    @Param('id') id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { status: string; message?: string },
  ) {
    return this.step11.updateStatusIncident(id, actor.userId, body);
  }

  // ---- Step 11E: Merchant Health Score ----
  @Get('health-scores/config')
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  getHealthConfig() {
    return this.step11.getHealthConfig();
  }

  @Patch('health-scores/config')
  @RequirePlatformRoles('ops_admin', 'super_admin')
  updateHealthConfig(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: { amberThreshold: number; redThreshold: number },
  ) {
    return this.step11.updateHealthConfig(actor.userId, body);
  }

  @Get('health-scores/at-risk')
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  getAtRiskMerchants() {
    return this.step11.getAtRiskMerchants();
  }

  @Get('merchants/:orgId/health')
  @RequirePlatformRoles('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin')
  getMerchantHealth(@Param('orgId') orgId: string) {
    return this.step11.getMerchantHealth(orgId);
  }

  @Post('health-scores/recalculate')
  @HttpCode(200)
  @RequirePlatformRoles('risk_analyst', 'ops_admin', 'super_admin')
  recalculateHealth(@Body() body: { organizationId?: string }) {
    return this.step11.recalculateMerchantHealthScores(body?.organizationId);
  }
}
