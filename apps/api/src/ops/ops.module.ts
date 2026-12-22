import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { OpsController } from './ops.controller.js';
import { OpsService } from './ops.service.js';
import { PlatformRoleGuard } from './platform-role.guard.js';

@Module({
  imports: [AuthModule],
  controllers: [OpsController],
  providers: [OpsService, PlatformRoleGuard],
  exports: [OpsService, PlatformRoleGuard],
})
export class OpsModule {}
