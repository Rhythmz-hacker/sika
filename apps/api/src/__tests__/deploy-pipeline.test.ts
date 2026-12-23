import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deploySingleApp, runDeployPlan } from '../../../../scripts/coolify-deploy.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');

describe('Coolify deploy script & workflow security', () => {
  let server: http.Server;
  let baseUrl = '';
  let state: {
    patchedTag: string | null;
    deployMethodMode: 'post' | 'get-fallback' | 'fail-deploy' | 'timeout';
    healthVersion: string;
    calls: string[];
  };

  beforeAll(async () => {
    state = {
      patchedTag: null,
      deployMethodMode: 'post',
      healthVersion: 'abc1234',
      calls: [],
    };

    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      state.calls.push(`${req.method} ${url.pathname}`);

      if (req.method === 'PATCH' && url.pathname.startsWith('/api/v1/applications/')) {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const parsed = JSON.parse(body || '{}') as { docker_registry_image_tag?: string };
          state.patchedTag = parsed.docker_registry_image_tag ?? null;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }

      if (url.pathname === '/api/v1/deploy') {
        const uuid = url.searchParams.get('uuid');
        if (state.deployMethodMode === 'get-fallback' && req.method === 'POST') {
          res.writeHead(405, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Method Not Allowed' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            deployments: [{ deployment_uuid: `dep-${uuid}` }],
          }),
        );
        return;
      }

      if (req.method === 'GET' && url.pathname.startsWith('/api/v1/deployments/')) {
        const dep = url.pathname.split('/').pop();
        if (state.deployMethodMode === 'fail-deploy' && dep === 'dep-mig-uuid') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'failed' }));
          return;
        }
        if (state.deployMethodMode === 'timeout') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'in_progress' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'finished' }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', version: state.healthVersion }));
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('deploys via POST, polls until finished, and verifies /health version', async () => {
    state.calls = [];
    state.deployMethodMode = 'post';
    state.healthVersion = 'abc1234';

    const res = await deploySingleApp({
      coolifyUrl: baseUrl,
      coolifyToken: 'super-secret-token-xyz',
      name: 'api',
      uuid: 'api-uuid',
      imageTag: 'sha-abc1234',
      healthUrl: `${baseUrl}/health`,
      expectedVersion: 'abc1234',
      pollIntervalMs: 5,
    });

    expect(state.patchedTag).toBe('sha-abc1234');
    expect(res.health).toBe('200 (abc1234)');
    expect(state.calls).toContain('POST /api/v1/deploy');
  });

  it('falls back to GET /api/v1/deploy once when POST returns 405', async () => {
    state.calls = [];
    state.deployMethodMode = 'get-fallback';

    await deploySingleApp({
      coolifyUrl: baseUrl,
      coolifyToken: 'super-secret-token-xyz',
      name: 'worker',
      uuid: 'worker-uuid',
      imageTag: 'sha-abc1234',
      pollIntervalMs: 5,
    });

    expect(state.calls).toContain('POST /api/v1/deploy');
    expect(state.calls).toContain('GET /api/v1/deploy');
  });

  it('stops api/worker/web when migrate deployment fails', async () => {
    state.calls = [];
    state.deployMethodMode = 'fail-deploy';

    await expect(
      runDeployPlan({
        coolifyUrl: baseUrl,
        coolifyToken: 'super-secret-token-xyz',
        migrate: { uuid: 'mig-uuid', imageTag: 'sha-abc1234' },
        apps: [{ name: 'api', uuid: 'api-uuid', imageTag: 'sha-abc1234' }],
        pollIntervalMs: 5,
      }),
    ).rejects.toThrow(/Coolify deployment failed for migrate/);

    expect(state.calls.some((c) => c.includes('api-uuid'))).toBe(false);
  });

  it('times out clearly and never leaks the Coolify token', async () => {
    state.deployMethodMode = 'timeout';
    const token = 'very-secret-coolify-token-999';

    let errorMessage = '';
    try {
      await deploySingleApp({
        coolifyUrl: baseUrl,
        coolifyToken: token,
        name: 'api',
        uuid: 'api-uuid',
        imageTag: 'sha-abc1234',
        deployTimeoutMs: 25,
        pollIntervalMs: 5,
      });
    } catch (err) {
      errorMessage = (err as Error).message;
    }

    expect(errorMessage).toMatch(/Timed out waiting for api deployment/);
    expect(errorMessage).not.toContain(token);
  });

  it('workflow files contain no ssh commands, private keys, or hard-coded tokens', () => {
    const wfDir = path.join(repoRoot, '.github', 'workflows');
    const files = fs.readdirSync(wfDir).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'));
    expect(files.length).toBeGreaterThanOrEqual(3);

    for (const file of files) {
      const content = fs.readFileSync(path.join(wfDir, file), 'utf8');
      expect(content.toLowerCase()).not.toMatch(/\bssh\b/);
      expect(content).not.toContain('-----BEGIN');
      expect(content).not.toMatch(/ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/);
    }
  });
});
