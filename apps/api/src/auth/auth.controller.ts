import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { normalizeGhanaPhone } from '@sika/shared';
import { loadConfig } from '../config.js';
import { AuthRateLimitGuard } from './auth-rate-limit.guard.js';
import { AuthService } from './auth.service.js';
import type { AuthenticatedUser, OtpChannel, OtpPurpose } from './auth.types.js';
import { CurrentUser, JwtAuthGuard } from './jwt-auth.guard.js';
import { OtpDispatcher } from './otp.dispatcher.js';

@Controller('v1/auth')
@UseGuards(AuthRateLimitGuard)
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(OtpDispatcher) private readonly otpDispatcher: OtpDispatcher,
  ) {}

  @Get('test-otp')
  getTestOtp(@Query('destination') destination: string, @Query('purpose') purpose?: OtpPurpose) {
    if (loadConfig().nodeEnv !== 'test') {
      throw new NotFoundException();
    }
    const norm = destination.includes('@')
      ? destination.trim().toLowerCase()
      : normalizeGhanaPhone(destination);
    return { code: this.otpDispatcher.getLastCode(norm, purpose ?? 'login') ?? null };
  }

  @Post('register')
  register(
    @Body()
    body: {
      fullName: string;
      phone?: string;
      email?: string;
      password?: string;
      deviceFingerprint?: string;
      acceptedTermsVersion?: string;
      acceptedPrivacyVersion?: string;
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
  async logout(@Body() body: { refreshToken?: string }, @Req() req: Request) {
    let sessionId: string | undefined;
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      try {
        sessionId = this.authService.verifyAccessToken(authHeader.slice(7).trim()).sessionId;
      } catch {
        // ignore expired token on logout
      }
    }
    await this.authService.logout(body?.refreshToken, sessionId);
  }

  @Post('logout-all')
  @HttpCode(204)
  @UseGuards(JwtAuthGuard)
  async logoutAll(@CurrentUser() user: AuthenticatedUser) {
    await this.authService.logoutAll(user.userId);
  }

  @Get('sessions')
  @UseGuards(JwtAuthGuard)
  listSessions(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.listSessions(user.userId, user.sessionId);
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  @UseGuards(JwtAuthGuard)
  async revokeSession(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    await this.authService.revokeSession(user.userId, id);
  }

  @Post('change-password')
  @HttpCode(204)
  @UseGuards(JwtAuthGuard)
  async changePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { currentPassword: string; newPassword: string },
  ) {
    await this.authService.changePassword(user.userId, body.currentPassword, body.newPassword);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.getMe(user.userId);
  }

  @Get('legal-status')
  @UseGuards(JwtAuthGuard)
  legalStatus(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.getLegalStatus(user.userId);
  }

  @Post('legal-accept')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  legalAccept(@CurrentUser() user: AuthenticatedUser, @Req() req: Request) {
    return this.authService.acceptLegalVersions(user.userId, req.ip, req.headers['user-agent']);
  }

  @Post('wallet-pin')
  @HttpCode(204)
  @UseGuards(JwtAuthGuard)
  async setWalletPin(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { pin: string; otpCode?: string },
  ) {
    await this.authService.setWalletPin(user.userId, body.pin, body.otpCode);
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
