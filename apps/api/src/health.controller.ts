import fs from 'node:fs';
import path from 'node:path';
import {
  Controller,
  Get,
  Inject,
  Injectable,
  type NestMiddleware,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import type pg from 'pg';
import { Redis } from 'ioredis';
import { getEmailHealthStatus } from '@sika/notifications';
import { PG_POOL } from './database/database.module.js';
import { SIKA_OPENAPI_SPEC } from './openapi.js';
import { REDIS_CLIENT } from './redis/redis.module.js';

function resolveMigrationsDir(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'migrations'),
    path.resolve(process.cwd(), '../../migrations'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return null;
}

export function getExpectedMigrationFiles(): string[] {
  const dir = resolveMigrationsDir();
  if (!dir) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

export async function checkSchemaMigrations(
  pool: pg.Pool,
  expectedFiles: string[] = getExpectedMigrationFiles(),
): Promise<{ up: boolean; missing: string[] }> {
  if (expectedFiles.length === 0) {
    return { up: true, missing: [] };
  }
  try {
    const res = await pool.query<{ filename: string }>(
      'SELECT filename FROM sika.schema_migrations',
    );
    const applied = new Set(res.rows.map((r) => r.filename));
    const missing = expectedFiles.filter((f) => !applied.has(f));
    return { up: missing.length === 0, missing };
  } catch {
    return { up: false, missing: expectedFiles };
  }
}

@Injectable()
export class SchemaReadinessMiddleware implements NestMiddleware {
  private verified = false;

  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async use(_req: Request, _res: Response, next: NextFunction): Promise<void> {
    if (!this.verified) {
      const status = await checkSchemaMigrations(this.pool);
      if (!status.up) {
        throw new ServiceUnavailableException({
          status: 'error',
          message: 'Database schema migrations are pending',
          missingMigrations: status.missing,
        });
      }
      this.verified = true;
    }
    next();
  }
}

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
    let migrationsUp = false;
    let missingMigrations: string[] = [];

    try {
      await this.pool.query('SELECT 1');
      dbUp = true;
    } catch {
      dbUp = false;
    }

    if (dbUp) {
      const mig = await checkSchemaMigrations(this.pool);
      migrationsUp = mig.up;
      missingMigrations = mig.missing;
    }

    try {
      const pong = await this.redis.ping();
      redisUp = pong === 'PONG';
    } catch {
      redisUp = false;
    }

    if (!dbUp || !redisUp || !migrationsUp) {
      throw new ServiceUnavailableException({
        status: 'error',
        db: dbUp ? 'up' : 'down',
        redis: redisUp ? 'up' : 'down',
        migrations: migrationsUp ? 'up' : 'behind',
        ...(missingMigrations.length > 0 ? { missingMigrations } : {}),
      });
    }

    return {
      status: 'ok',
      version: process.env.APP_VERSION ?? 'dev',
      db: 'up',
      redis: 'up',
      migrations: 'up',
      email: getEmailHealthStatus(),
    };
  }

  @Get('v1/openapi.json')
  getOpenApi() {
    return SIKA_OPENAPI_SPEC;
  }
}
