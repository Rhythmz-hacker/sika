import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { ApiKeyGuard } from './api-key.guard.js';
import { ApiKeysController } from './api-keys.controller.js';
import { ApiKeysService } from './api-keys.service.js';
import { GatewayController } from './gateway.controller.js';
import { IdempotencyInterceptor } from './idempotency.interceptor.js';
import { RequestIdMiddleware } from './request-id.middleware.js';

@Module({
  imports: [AuthModule, OrganizationsModule],
  controllers: [ApiKeysController, GatewayController],
  providers: [ApiKeysService, ApiKeyGuard, IdempotencyInterceptor, RequestIdMiddleware],
  exports: [ApiKeysService, ApiKeyGuard, IdempotencyInterceptor, RequestIdMiddleware],
})
export class DeveloperModule {}
