import { Controller, Get, Inject } from '@nestjs/common';
import type pg from 'pg';
import { Redis } from 'ioredis';
import { PG_POOL } from './database/database.module.js';
import { REDIS_CLIENT } from './redis/redis.module.js';

@Controller('health')
export class HealthController {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  @Get()
  async check() {
    await this.pool.query('SELECT 1');
    const pong = await this.redis.ping();
    return { status: 'ok', db: 'up', redis: pong === 'PONG' ? 'up' : 'degraded' };
  }
}
