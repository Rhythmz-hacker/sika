import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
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
  subscribe(@Body() body: { email: string }) {
    return this.status.subscribe(body.email);
  }
}
