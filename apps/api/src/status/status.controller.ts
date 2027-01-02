import { Body, Controller, Get, HttpCode, Inject, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { StatusService } from './status.service.js';

@Controller('v1/status')
export class StatusController {
  constructor(@Inject(StatusService) private readonly status: StatusService) {}

  @Get()
  getStatus() {
    return this.status.getPublicStatus();
  }

  @Post('subscribe')
  @HttpCode(200)
  subscribe(@Body() body: { email: string }, @Req() req: Request) {
    return this.status.subscribe(body.email, req.ip);
  }

  @Get('confirm')
  confirm(@Query('token') token: string) {
    return this.status.confirmSubscription(token ?? '');
  }

  @Get('unsubscribe')
  unsubscribe(@Query('token') token: string) {
    return this.status.unsubscribe(token ?? '');
  }
}
