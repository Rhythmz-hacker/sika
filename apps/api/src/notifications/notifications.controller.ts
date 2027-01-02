import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Patch,
  Post,
  Query,
  type RawBodyRequest,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { NotificationsService } from './notifications.service.js';

@Controller('v1/notifications')
export class NotificationsController {
  constructor(
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
  ) {}

  @Get('verify-email')
  verifyEmailGet(@Query('token') token: string) {
    return this.notifications.verifyEmail(token);
  }

  @Post('verify-email')
  verifyEmailPost(@Body() body: { token: string }) {
    return this.notifications.verifyEmail(body.token);
  }

  @Post('password-reset/request')
  requestReset(@Body() body: { email: string }) {
    return this.notifications.requestPasswordReset(body.email);
  }

  @Post('password-reset/confirm')
  confirmReset(@Body() body: { token: string; newPassword: string }) {
    return this.notifications.confirmPasswordReset(body.token, body.newPassword);
  }

  @Get('unsubscribe')
  unsubscribe(@Query('token') token: string) {
    return this.notifications.unsubscribe(token);
  }

  @Patch('preferences')
  @UseGuards(JwtAuthGuard)
  updatePreferences(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() body: { template: string; enabled: boolean },
  ) {
    return this.notifications.updatePreferences(req.user.userId, body);
  }

  @Post('webhooks/bounce')
  handleBounce(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-email-signature') signature: string | undefined,
    @Body() body: { email?: string; reason?: string; provider?: string; eventId?: string },
  ) {
    const raw = req.rawBody ?? Buffer.from(JSON.stringify(body ?? {}), 'utf8');
    return this.notifications.handleBounceWebhook(raw, signature, body);
  }
}
