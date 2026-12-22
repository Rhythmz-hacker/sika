import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthRateLimitGuard } from './auth-rate-limit.guard.js';
import { AuthService } from './auth.service.js';
import type { AuthenticatedUser, OtpChannel, OtpPurpose } from './auth.types.js';
import { CurrentUser, JwtAuthGuard } from './jwt-auth.guard.js';

@Controller('v1/auth')
@UseGuards(AuthRateLimitGuard)
export class AuthController {
  constructor(@Inject(AuthService) private readonly authService: AuthService) {}

  @Post('register')
  register(
    @Body()
    body: {
      fullName: string;
      phone?: string;
      email?: string;
      password?: string;
      deviceFingerprint?: string;
    },
    @Req() req: Request,
  ) {
    return this.authService.register({
      ...body,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('otp/request')
  @HttpCode(200)
  requestOtp(
    @Body() body: { destination: string; purpose: OtpPurpose; channel?: OtpChannel },
  ) {
    return this.authService.requestOtp(body);
  }

  @Post('otp/verify')
  @HttpCode(200)
  verifyOtp(
    @Body()
    body: {
      destination: string;
      purpose: OtpPurpose;
      code: string;
      deviceFingerprint?: string;
      loginChallenge?: string;
    },
    @Req() req: Request,
  ) {
    return this.authService.verifyOtp({
      ...body,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('login')
  @HttpCode(200)
  login(
    @Body() body: { identifier: string; password: string; deviceFingerprint?: string },
    @Req() req: Request,
  ) {
    return this.authService.login({
      ...body,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('refresh')
  @HttpCode(200)
  refresh(@Body() body: { refreshToken: string }, @Req() req: Request) {
    return this.authService.refresh({
      refreshToken: body.refreshToken,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Body() body: { refreshToken: string }) {
    await this.authService.logout(body.refreshToken);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.getMe(user.userId);
  }

  @Post('wallet-pin')
  @HttpCode(204)
  @UseGuards(JwtAuthGuard)
  async setWalletPin(@CurrentUser() user: AuthenticatedUser, @Body() body: { pin: string }) {
    await this.authService.setWalletPin(user.userId, body.pin);
  }

  @Post('wallet-pin/verify')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  async verifyWalletPin(@CurrentUser() user: AuthenticatedUser, @Body() body: { pin: string }) {
    const valid = await this.authService.verifyWalletPin(user.userId, body.pin);
    if (!valid) {
      throw new UnauthorizedException('Invalid wallet PIN');
    }
    return { verified: true };
  }
}
