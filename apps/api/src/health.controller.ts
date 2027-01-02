import fs from 'node:fs';
import path from 'node:path';
import {
  Controller,
  Get,
  Inject,
  Injectable,
  type NestMiddleware,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import type pg from 'pg';
import { Redis } from 'ioredis';
import { getEmailHealthStatus } from '@sika/notifications';
import { JwtAuthGuard } from './auth/jwt-auth.guard.js';
import { PG_POOL } from './database/database.module.js';
import { SIKA_OPENAPI_SPEC } from './openapi.js';
import { PlatformRoleGuard, RequirePlatformRoles } from './ops/platform-role.guard.js';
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

  private async probe() {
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

    let workerHeartbeatRaw: string | null = null;
    try {
      const pong = await this.redis.ping();
      redisUp = pong === 'PONG';
      if (redisUp) {
        workerHeartbeatRaw = await this.redis.get('sika:worker:heartbeat');
      }
    } catch {
      redisUp = false;
    }

    const heartbeatMs = workerHeartbeatRaw ? Number(workerHeartbeatRaw) : NaN;
    const heartbeatAgeSeconds = Number.isFinite(heartbeatMs)
      ? Math.max(0, Math.floor((Date.now() - heartbeatMs) / 1000))
      : null;
    const worker = {
      status: heartbeatAgeSeconds !== null && heartbeatAgeSeconds <= 90 ? 'up' : 'stale',
      heartbeatAgeSeconds,
      lastHeartbeatAt: Number.isFinite(heartbeatMs) ? new Date(heartbeatMs).toISOString() : null,
    };

    return {
      version: process.env.APP_VERSION ?? 'dev',
      dbUp,
      redisUp,
      migrationsUp,
      missingMigrations,
      worker,
    };
  }

  @Get('health')
  async check() {
    const p = await this.probe();
    if (!p.dbUp || !p.redisUp || !p.migrationsUp) {
      throw new ServiceUnavailableException({
        status: 'error',
        version: p.version,
      });
    }

    return {
      status: 'ok',
      version: p.version,
    };
  }

  @Get('health/details')
  @UseGuards(JwtAuthGuard, PlatformRoleGuard)
  @RequirePlatformRoles('ops_admin', 'super_admin')
  async details() {
    const p = await this.probe();
    const payload = {
      status: p.dbUp && p.redisUp && p.migrationsUp ? 'ok' : 'error',
      version: p.version,
      db: p.dbUp ? 'up' : 'down',
      redis: p.redisUp ? 'up' : 'down',
      migrations: p.migrationsUp ? 'up' : 'behind',
      ...(p.missingMigrations.length > 0 ? { missingMigrations: p.missingMigrations } : {}),
      email: getEmailHealthStatus(),
      worker: p.worker,
    };

    if (!p.dbUp || !p.redisUp || !p.migrationsUp) {
      throw new ServiceUnavailableException(payload);
    }

    return payload;
  }

  @Get('v1/openapi.json')
  getOpenApi() {
    return SIKA_OPENAPI_SPEC;
  }
}
