import { Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthController } from './health.controller.js';
import { LedgerModule } from './ledger/ledger.module.js';
import { OpsModule } from './ops/ops.module.js';
import { OrganizationsModule } from './organizations/organizations.module.js';
import { RedisModule } from './redis/redis.module.js';
import { StorageModule } from './storage/storage.module.js';

@Module({
  imports: [
    DatabaseModule,
    RedisModule,
    LedgerModule,
    StorageModule,
    AuthModule,
    OrganizationsModule,
    OpsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
