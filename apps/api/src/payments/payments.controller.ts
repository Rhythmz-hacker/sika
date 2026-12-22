import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { Request } from 'express';
import type { CurrencyCode, RailCode } from '@sika/shared';
import { ApiKeyGuard, CurrentApiContext } from '../developer/api-key.guard.js';
import type { ApiContext } from '../developer/developer.types.js';
import { IdempotencyInterceptor } from '../developer/idempotency.interceptor.js';
import { PaymentsService } from './payments.service.js';

@Controller('v1/payments')
@UseGuards(ApiKeyGuard)
export class PaymentsController {
  constructor(@Inject(PaymentsService) private readonly payments: PaymentsService) {}

  @Post('resolve-name')
  @HttpCode(200)
  resolveName(@Body() body: { rail: RailCode; phone: string }) {
    return this.payments.resolveName(body.rail, body.phone);
  }

  @Post()
  @UseInterceptors(IdempotencyInterceptor)
  create(
    @CurrentApiContext() ctx: ApiContext,
    @Body()
    body: {
      amountMinor: number | string;
      currency?: CurrencyCode;
      rail: RailCode;
      payerPhone?: string;
      cardToken?: string;
      merchantReference?: string;
      description?: string;
      metadata?: Record<string, unknown>;
      cardNumber?: unknown;
      cvv?: unknown;
      cvc?: unknown;
      pan?: unknown;
    },
    @Req() req: Request,
  ) {
    return this.payments.createPayment(ctx, body, { ip: req.ip });
  }

  @Get(':reference')
  get(@CurrentApiContext() ctx: ApiContext, @Param('reference') reference: string) {
    return this.payments.getPayment(ctx, reference);
  }

  @Post(':reference/refunds')
  @UseInterceptors(IdempotencyInterceptor)
  refund(
    @CurrentApiContext() ctx: ApiContext,
    @Param('reference') reference: string,
    @Body() body: { amountMinor?: number | string; reason?: string },
  ) {
    return this.payments.refundPayment(ctx, reference, body);
  }
}
