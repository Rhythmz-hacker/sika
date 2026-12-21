import { Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthController } from './health.controller.js';
import { RedisModule } from './redis/redis.module.js';

@Module({
  imports: [DatabaseModule, RedisModule, AuthModule],
  controllers: [HealthController],
})
export class AppModule {}
