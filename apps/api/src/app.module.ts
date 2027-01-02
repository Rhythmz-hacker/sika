import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { AuthModule } from './auth/auth.module.js';
import { ConsoleModule } from './console/console.module.js';
import { ControlModule } from './control/control.module.js';
import { DatabaseModule } from './database/database.module.js';
import { DeveloperModule } from './developer/developer.module.js';
import { RequestIdMiddleware } from './developer/request-id.middleware.js';
import { HealthController, SchemaReadinessMiddleware } from './health.controller.js';
import { LedgerModule } from './ledger/ledger.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { OpsModule } from './ops/ops.module.js';
import { OrganizationsModule } from './organizations/organizations.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { RedisModule } from './redis/redis.module.js';
import { StatusModule } from './status/status.module.js';
import { StorageModule } from './storage/storage.module.js';
import { WalletModule } from './wallet/wallet.module.js';

@Module({
  imports: [
    DatabaseModule,
    RedisModule,
    LedgerModule,
    NotificationsModule,
    StorageModule,
    StatusModule,
    AuthModule,
    ConsoleModule,
    ControlModule,
    OrganizationsModule,
    OpsModule,
    DeveloperModule,
    PaymentsModule,
    WalletModule,
  ],
  controllers: [HealthController],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('*');
    consumer.apply(SchemaReadinessMiddleware).forRoutes('v1/(.*)');
  }
}
