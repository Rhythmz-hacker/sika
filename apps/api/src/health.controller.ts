import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import type pg from 'pg';
import { Redis } from 'ioredis';
import { PG_POOL } from './database/database.module.js';
import { SIKA_OPENAPI_SPEC } from './openapi.js';
import { REDIS_CLIENT } from './redis/redis.module.js';

@Controller()
export class HealthController {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  @Get('health')
  async check() {
    let dbUp = false;
    let redisUp = false;

    try {
      await this.pool.query('SELECT 1');
      dbUp = true;
    } catch {
      dbUp = false;
    }

    try {
      const pong = await this.redis.ping();
      redisUp = pong === 'PONG';
    } catch {
      redisUp = false;
    }

    if (!dbUp || !redisUp) {
      throw new ServiceUnavailableException({
        status: 'error',
        db: dbUp ? 'up' : 'down',
        redis: redisUp ? 'up' : 'down',
      });
    }

    return { status: 'ok', db: 'up', redis: 'up' };
  }

  @Get('v1/openapi.json')
  getOpenApi() {
    return SIKA_OPENAPI_SPEC;
  }
}
