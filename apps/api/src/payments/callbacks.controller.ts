import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { PaymentsService } from './payments.service.js';

@Controller('v1/callbacks')
export class CallbacksController {
  constructor(@Inject(PaymentsService) private readonly payments: PaymentsService) {}

  @Post(':provider')
  @HttpCode(200)
  handleCallback(
    @Param('provider') provider: string,
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Body() body: Record<string, unknown>,
    @Req() req: Request & { rawBody?: Buffer },
  ) {
    const rawBodyString = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(body);
    return this.payments.ingestCallback(provider, headers, rawBodyString, body);
  }
}
