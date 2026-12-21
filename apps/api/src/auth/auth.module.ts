import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { OtpDispatcher } from './otp.dispatcher.js';

@Module({
  controllers: [AuthController],
  providers: [AuthService, OtpDispatcher, JwtAuthGuard],
  exports: [AuthService, JwtAuthGuard, OtpDispatcher],
})
export class AuthModule {}
