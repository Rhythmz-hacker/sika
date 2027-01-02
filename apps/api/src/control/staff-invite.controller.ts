import { Body, Controller, Get, HttpCode, Inject, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ControlStaffService } from './control-staff.service.js';

@Controller('v1/control/invite')
export class StaffInviteController {
  constructor(@Inject(ControlStaffService) private readonly staff: ControlStaffService) {}

  @Get('lookup')
  lookup(@Query('token') token: string) {
    return this.staff.lookupInvite(token);
  }

  @Post('send-code')
  @HttpCode(200)
  sendCode(@Body() body: { token: string }) {
    return this.staff.sendInviteOtp(body.token);
  }

  @Post('accept')
  @HttpCode(200)
  accept(
    @Body() body: { token: string; otpCode: string; password: string },
    @Req() req: Request,
  ) {
    return this.staff.acceptInvite(body, req.ip, req.headers['user-agent']);
  }
}
