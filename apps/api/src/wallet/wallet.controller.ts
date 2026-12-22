import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import type { RailCode } from '@sika/shared';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser, JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { WalletService } from './wallet.service.js';

@Controller('v1/wallet')
@UseGuards(JwtAuthGuard)
export class WalletController {
  constructor(@Inject(WalletService) private readonly wallet: WalletService) {}

  @Get('summary')
  getSummary(
    @CurrentUser() user: AuthenticatedUser,
    @Query('livemode') livemode?: string,
  ) {
    return this.wallet.getSummary(user.userId, livemode === 'true');
  }

  @Post('funding-sources')
  linkFundingSource(
    @CurrentUser() user: AuthenticatedUser,
    @Body()
    body: {
      rail: 'mtn_momo' | 'telecel_cash' | 'at_money';
      accountNumber: string;
      livemode?: boolean;
    },
  ) {
    return this.wallet.linkFundingSource(user.userId, Boolean(body.livemode), body);
  }

  @Get('lookup')
  lookup(@Query('identifier') identifier: string, @Query('rail') rail?: RailCode) {
    return this.wallet.lookupRecipient(identifier, rail);
  }

  @Post('topup')
  topUp(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: { fundingSourceId: string; amountMinor: number | string; livemode?: boolean },
  ) {
    return this.wallet.topUp(user.userId, Boolean(body.livemode), idempotencyKey, body);
  }

  @Post('send')
  sendMoney(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body()
    body: {
      identifier: string;
      rail?: RailCode;
      amountMinor: number | string;
      note?: string;
      pin: string;
      livemode?: boolean;
    },
  ) {
    return this.wallet.sendMoney(user.userId, Boolean(body.livemode), idempotencyKey, body);
  }

  @Post('withdraw')
  withdraw(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body()
    body: {
      fundingSourceId: string;
      amountMinor: number | string;
      pin: string;
      livemode?: boolean;
    },
  ) {
    return this.wallet.withdraw(user.userId, Boolean(body.livemode), idempotencyKey, body);
  }

  @Get('qr')
  getSignedQr(
    @CurrentUser() user: AuthenticatedUser,
    @Query('livemode') livemode?: string,
    @Query('amountMinor') amountMinor?: string,
  ) {
    return this.wallet.getSignedQr(user.userId, livemode === 'true', amountMinor);
  }

  @Post('qr/verify')
  @HttpCode(200)
  verifySignedQr(@Body() body: { payload: string; sig: string }) {
    return this.wallet.verifySignedQr(body.payload, body.sig);
  }

  @Post('requests')
  createMoneyRequest(
    @CurrentUser() user: AuthenticatedUser,
    @Body()
    body: { amountMinor: number | string; payerPhone?: string; note?: string; livemode?: boolean },
  ) {
    return this.wallet.createMoneyRequest(user.userId, Boolean(body.livemode), body);
  }

  @Get('billers')
  listBillers() {
    return this.wallet.listBillers();
  }

  @Post('bill-pay')
  payBill(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body()
    body: {
      billerCode: string;
      customerAccount: string;
      amountMinor: number | string;
      pin: string;
      livemode?: boolean;
    },
  ) {
    return this.wallet.payBill(user.userId, Boolean(body.livemode), idempotencyKey, body);
  }

  @Post('susu/groups')
  createSusuGroup(
    @CurrentUser() user: AuthenticatedUser,
    @Body()
    body: {
      name: string;
      contributionMinor: number | string;
      frequency?: 'weekly' | 'monthly';
      livemode?: boolean;
    },
  ) {
    return this.wallet.createSusuGroup(user.userId, Boolean(body.livemode), body);
  }

  @Post('susu/groups/:groupId/invite')
  inviteSusuMember(
    @Param('groupId') groupId: string,
    @Body() body: { phone: string; livemode?: boolean },
  ) {
    return this.wallet.inviteSusuMember(groupId, Boolean(body.livemode), body.phone);
  }

  @Post('susu/groups/:groupId/contribute')
  contributeSusu(
    @CurrentUser() user: AuthenticatedUser,
    @Param('groupId') groupId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: { pin: string; livemode?: boolean },
  ) {
    return this.wallet.contributeSusu(
      user.userId,
      groupId,
      Boolean(body.livemode),
      idempotencyKey,
      body.pin,
    );
  }

  @Get('susu/groups/:groupId')
  getSusuGroup(@Param('groupId') groupId: string) {
    return this.wallet.getSusuGroup(groupId);
  }

  @Post('susu/process-due')
  processSusuDue(@Body() body: { asOfDate?: string; graceDays?: number }) {
    return this.wallet.processSusuDueCycles(body);
  }
}
