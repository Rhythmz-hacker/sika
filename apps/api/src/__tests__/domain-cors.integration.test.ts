import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Controller, Get, INestApplication, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCorsOptions } from '../cors.js';

@Controller('cors-probe')
class CorsProbeController {
  @Get()
  ping() {
    return { ok: true };
  }
}

@Module({
  controllers: [CorsProbeController],
})
class CorsProbeModule {}

describe('Domain hygiene & CORS enforcement', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [CorsProbeModule],
    }).compile();

    app = moduleRef.createNestApplication();
    app.enableCors(
      createCorsOptions([
        'https://sika.munpesa.com',
        'https://sika.4.245.16.85.sslip.io',
      ]),
    );
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('has no sslip.io references in code outside .env.example and docs', () => {
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
    const trackedFiles = execSync('git ls-files', { cwd: repoRoot, encoding: 'utf8' })
      .split('\n')
      .map((f) => f.trim())
      .filter(Boolean);

    const offenders: string[] = [];

    for (const rel of trackedFiles) {
      if (
        rel === '.env.example' ||
        rel.endsWith('.md') ||
        rel.startsWith('docs/') ||
        rel === 'apps/api/src/__tests__/domain-cors.integration.test.ts'
      ) {
        continue;
      }
      const abs = resolve(repoRoot, rel);
      if (!fs.existsSync(abs)) continue;
      const stat = fs.statSync(abs);
      if (!stat.isFile()) continue;
      const content = fs.readFileSync(abs, 'utf8');
      if (content.includes('sslip.io')) {
        offenders.push(rel);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('allows CORS for https://sika.munpesa.com from CORS_ALLOWED_ORIGINS', async () => {
    const res = await request(app.getHttpServer())
      .get('/cors-probe')
      .set('Origin', 'https://sika.munpesa.com');

    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('https://sika.munpesa.com');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('allows CORS for temporary transition origin when included in CORS_ALLOWED_ORIGINS', async () => {
    const res = await request(app.getHttpServer())
      .get('/cors-probe')
      .set('Origin', 'https://sika.4.245.16.85.sslip.io');

    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('https://sika.4.245.16.85.sslip.io');
  });

  it('refuses CORS for an unknown origin (no Access-Control-Allow-Origin)', async () => {
    const res = await request(app.getHttpServer())
      .get('/cors-probe')
      .set('Origin', 'https://evil.attacker.example');

    expect(res.headers['access-control-allow-origin']).toBeUndefined();

    const preflight = await request(app.getHttpServer())
      .options('/cors-probe')
      .set('Origin', 'https://evil.attacker.example')
      .set('Access-Control-Request-Method', 'POST');

    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
  });
});
