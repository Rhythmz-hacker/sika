import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { ApiKeyGuard } from './api-key.guard.js';
import { ApiKeysController } from './api-keys.controller.js';
import { ApiKeysService } from './api-keys.service.js';
import { GatewayController } from './gateway.controller.js';
import { IdempotencyInterceptor } from './idempotency.interceptor.js';
import { RequestIdMiddleware } from './request-id.middleware.js';
import { WebhooksController } from './webhooks.controller.js';
import { WebhooksService } from './webhooks.service.js';

@Module({
  imports: [AuthModule, OrganizationsModule],
  controllers: [ApiKeysController, GatewayController, WebhooksController],
  providers: [
    ApiKeysService,
    WebhooksService,
    ApiKeyGuard,
    IdempotencyInterceptor,
    RequestIdMiddleware,
  ],
  exports: [ApiKeysService, WebhooksService, ApiKeyGuard, IdempotencyInterceptor, RequestIdMiddleware],
})
export class DeveloperModule {}
