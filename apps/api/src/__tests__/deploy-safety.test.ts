import 'reflect-metadata';
import { ServiceUnavailableException } from '@nestjs/common';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { HealthController, getExpectedMigrationFiles } from '../health.controller.js';

describe('Production config safety & /health', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  function setValidProdEnv() {
    process.env.NODE_ENV = 'production';
    process.env.DATABASE_URL = 'postgresql://sika_app:prodStrongPass123456@pg:5432/sika';
    process.env.REDIS_URL = 'redis://:prodRedisPass123456@redis:6379';
    process.env.JWT_ACCESS_SECRET = 'a'.repeat(40);
    process.env.JWT_REFRESH_SECRET = 'b'.repeat(40);
    process.env.HASH_PEPPER = 'c'.repeat(40);
    process.env.ENCRYPTION_KEY_HEX = 'f'.repeat(64);
    process.env.MINIO_ENDPOINT = 'http://minio:9000';
    process.env.MINIO_ACCESS_KEY = 'prod_minio_key';
    process.env.MINIO_SECRET_KEY = 'prod_minio_secret_12345';
    delete process.env.OTP_CONSOLE_STUB;
  }

  it('refuses to start in production if any secret is missing or a dev default', () => {
    setValidProdEnv();
    expect(() => loadConfig()).not.toThrow();

    // Missing secret
    delete process.env.JWT_ACCESS_SECRET;
    expect(() => loadConfig()).toThrow(/Missing required production secret JWT_ACCESS_SECRET/);

    // Dev default secret
    setValidProdEnv();
    process.env.HASH_PEPPER = 'sika-dev-pepper-change-in-production';
    expect(() => loadConfig()).toThrow(/development default/);

    // Dev default encryption key
    setValidProdEnv();
    process.env.ENCRYPTION_KEY_HEX =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    expect(() => loadConfig()).toThrow(/development default/);

    // OTP console stub enabled
    setValidProdEnv();
    process.env.OTP_CONSOLE_STUB = 'true';
    expect(() => loadConfig()).toThrow(/OTP_CONSOLE_STUB=true is forbidden/);
  });

  it('/health returns 200 when Postgres, Redis & migrations are up and 503 if any is down or behind', async () => {
    const expected = getExpectedMigrationFiles();
    const healthyPool = {
      query: async (sql: string) => {
        if (sql.includes('schema_migrations')) {
          return { rows: expected.map((filename) => ({ filename })) };
        }
        return { rows: [{ '?column?': 1 }] };
      },
    } as never;
    const behindPool = {
      query: async (sql: string) => {
        if (sql.includes('schema_migrations')) {
          return { rows: expected.slice(0, -1).map((filename) => ({ filename })) };
        }
        return { rows: [{ '?column?': 1 }] };
      },
    } as never;
    const healthyRedis = {
      ping: async () => 'PONG',
      get: async () => String(Date.now()),
    } as never;
    const staleRedis = {
      ping: async () => 'PONG',
      get: async () => null,
    } as never;
    const failingPool = {
      query: async () => {
        throw new Error('PG down');
      },
    } as never;
    const failingRedis = {
      ping: async () => {
        throw new Error('Redis down');
      },
      get: async () => null,
    } as never;

    const okCtrl = new HealthController(healthyPool, healthyRedis);
    await expect(okCtrl.check()).resolves.toEqual({
      status: 'ok',
      version: expect.any(String),
    });

    await expect(okCtrl.details()).resolves.toMatchObject({
      status: 'ok',
      version: expect.any(String),
      db: 'up',
      redis: 'up',
      migrations: 'up',
      email: expect.objectContaining({
        provider: expect.any(String),
        configured: expect.any(Boolean),
      }),
      worker: expect.objectContaining({
        status: 'up',
        heartbeatAgeSeconds: expect.any(Number),
      }),
    });

    const staleCtrl = new HealthController(healthyPool, staleRedis);
    await expect(staleCtrl.details()).resolves.toMatchObject({
      worker: expect.objectContaining({
        status: 'stale',
        heartbeatAgeSeconds: null,
      }),
    });

    const dbDownCtrl = new HealthController(failingPool, healthyRedis);
    await expect(dbDownCtrl.check()).rejects.toBeInstanceOf(ServiceUnavailableException);

    const redisDownCtrl = new HealthController(healthyPool, failingRedis);
    await expect(redisDownCtrl.check()).rejects.toBeInstanceOf(ServiceUnavailableException);

    const behindCtrl = new HealthController(behindPool, healthyRedis);
    await expect(behindCtrl.check()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
