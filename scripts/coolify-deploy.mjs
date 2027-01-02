import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const DEFAULT_DEPLOY_TIMEOUT_MS = 8 * 60 * 1000;
const DEFAULT_HEALTH_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_POLL_INTERVAL_MS = 5_000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function redact(text, secret) {
  if (!secret || !text) return text;
  return String(text).split(secret).join('***');
}

async function fetchJson(url, opts, secret) {
  const res = await fetch(url, opts);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, text: redact(text, secret), json };
}

export async function deploySingleApp({
  coolifyUrl,
  coolifyToken,
  name,
  uuid,
  imageTag,
  healthUrl,
  expectedVersion,
  deployTimeoutMs = DEFAULT_DEPLOY_TIMEOUT_MS,
  healthTimeoutMs = DEFAULT_HEALTH_TIMEOUT_MS,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  sleepFn = sleep,
}) {
  const baseUrl = coolifyUrl.replace(/\/+$/, '');
  const authHeaders = {
    Authorization: `Bearer ${coolifyToken}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  const startedAt = Date.now();

  // 1. Pin image tag on the Coolify Docker Image resource
  const patchRes = await fetchJson(
    `${baseUrl}/api/v1/applications/${encodeURIComponent(uuid)}`,
    {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ docker_registry_image_tag: imageTag }),
    },
    coolifyToken,
  );
  if (!patchRes.ok) {
    throw new Error(
      `Failed to set image tag on ${name} (${patchRes.status}): ${patchRes.text}`,
    );
  }

  // 2. Trigger deployment (POST on Coolify 4.2+, fallback once to GET on 404/405)
  const deployUrl = `${baseUrl}/api/v1/deploy?uuid=${encodeURIComponent(uuid)}`;
  let deployRes = await fetchJson(
    deployUrl,
    { method: 'POST', headers: authHeaders },
    coolifyToken,
  );
  if (deployRes.status === 404 || deployRes.status === 405) {
    deployRes = await fetchJson(
      deployUrl,
      { method: 'GET', headers: authHeaders },
      coolifyToken,
    );
  }
  if (!deployRes.ok) {
    throw new Error(
      `Failed to trigger deploy for ${name} (${deployRes.status}): ${deployRes.text}`,
    );
  }

  const deploymentUuid =
    deployRes.json?.deployments?.[0]?.deployment_uuid ??
    deployRes.json?.deployment_uuid;
  if (!deploymentUuid) {
    throw new Error(`No deployment_uuid returned for ${name}: ${deployRes.text}`);
  }

  // 3. Poll deployment status until finished or failed
  const deployDeadline = Date.now() + deployTimeoutMs;
  let finalStatus = 'unknown';
  while (Date.now() < deployDeadline) {
    const pollRes = await fetchJson(
      `${baseUrl}/api/v1/deployments/${encodeURIComponent(deploymentUuid)}`,
      { method: 'GET', headers: authHeaders },
      coolifyToken,
    );
    if (!pollRes.ok) {
      throw new Error(
        `Failed to poll deployment ${deploymentUuid} for ${name} (${pollRes.status}): ${pollRes.text}`,
      );
    }

    const status = String(pollRes.json?.status ?? '').toLowerCase();
    if (status === 'finished') {
      finalStatus = status;
      break;
    }
    if (status === 'failed' || status === 'cancelled' || status === 'canceled') {
      throw new Error(`Coolify deployment failed for ${name} (${deploymentUuid}): status=${status}`);
    }
    await sleepFn(pollIntervalMs);
  }

  if (finalStatus !== 'finished') {
    throw new Error(`Timed out waiting for ${name} deployment ${deploymentUuid} after ${deployTimeoutMs}ms`);
  }

  // 4. Optional smoke test for versioned HTTP services
  let healthResult = 'n/a';
  if (healthUrl) {
    const healthDeadline = Date.now() + healthTimeoutMs;
    let passed = false;
    let lastDetail = 'no response';
    while (Date.now() < healthDeadline) {
      try {
        const res = await fetch(healthUrl, { headers: { Accept: 'application/json' } });
        const body = await res.json().catch(() => ({}));
        const actualVersion = body?.version;
        if (res.ok && (!expectedVersion || actualVersion === expectedVersion)) {
          passed = true;
          healthResult = `200 (${actualVersion ?? 'ok'})`;
          break;
        }
        lastDetail = `status=${res.status} version=${actualVersion ?? 'missing'}`;
      } catch (err) {
        lastDetail = err instanceof Error ? err.message : String(err);
      }
      await sleepFn(pollIntervalMs);
    }
    if (!passed) {
      throw new Error(
        `Health check timed out for ${name} at ${healthUrl} (expected version ${expectedVersion ?? 'any'}): ${lastDetail}`,
      );
    }
  }

  return {
    name,
    imageTag,
    durationMs: Date.now() - startedAt,
    health: healthResult,
  };
}

export async function runDeployPlan(plan) {
  const results = [];

  if (plan.migrate) {
    const migRes = await deploySingleApp({
      coolifyUrl: plan.coolifyUrl,
      coolifyToken: plan.coolifyToken,
      name: 'migrate',
      uuid: plan.migrate.uuid,
      imageTag: plan.migrate.imageTag,
      deployTimeoutMs: plan.deployTimeoutMs,
      healthTimeoutMs: plan.healthTimeoutMs,
      pollIntervalMs: plan.pollIntervalMs,
      sleepFn: plan.sleepFn,
    });
    results.push(migRes);
  }

  if (plan.apps.length > 0) {
    const appResults = await Promise.all(
      plan.apps.map((app) =>
        deploySingleApp({
          coolifyUrl: plan.coolifyUrl,
          coolifyToken: plan.coolifyToken,
          name: app.name,
          uuid: app.uuid,
          imageTag: app.imageTag,
          healthUrl: app.healthUrl,
          expectedVersion: app.expectedVersion,
          deployTimeoutMs: plan.deployTimeoutMs,
          healthTimeoutMs: plan.healthTimeoutMs,
          pollIntervalMs: plan.pollIntervalMs,
          sleepFn: plan.sleepFn,
        }),
      ),
    );
    results.push(...appResults);
  }

  return results;
}

function writeSummary(results) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  const lines = [
    '### Coolify Deploy Summary',
    '',
    '| App | Image Tag | Duration | Health |',
    '| --- | --- | --- | --- |',
    ...results.map(
      (r) =>
        `| ${r.name} | \`${r.imageTag}\` | ${(r.durationMs / 1000).toFixed(1)}s | ${r.health} |`,
    ),
    '',
  ];
  fs.appendFileSync(summaryPath, lines.join('\n'));
}

async function main() {
  const coolifyUrl = process.env.COOLIFY_URL;
  const coolifyToken = process.env.COOLIFY_TOKEN;
  const imageTag = process.env.IMAGE_TAG;
  const expectedVersion = process.env.EXPECTED_VERSION || undefined;

  if (!coolifyUrl || !coolifyToken || !imageTag) {
    throw new Error('COOLIFY_URL, COOLIFY_TOKEN, and IMAGE_TAG are required');
  }

  const deployApi = process.env.DEPLOY_API === 'true';
  const deployWorker = process.env.DEPLOY_WORKER === 'true';
  const deployWeb = process.env.DEPLOY_WEB === 'true';
  const runMigrate = process.env.DEPLOY_MIGRATE === 'true';

  const migrate =
    runMigrate && process.env.COOLIFY_UUID_MIGRATE
      ? { uuid: process.env.COOLIFY_UUID_MIGRATE, imageTag }
      : null;

  const apps = [];
  if (deployApi && process.env.COOLIFY_UUID_API) {
    apps.push({
      name: 'api',
      uuid: process.env.COOLIFY_UUID_API,
      imageTag,
      healthUrl: process.env.API_HEALTH_URL || undefined,
      expectedVersion,
    });
  }
  if (deployWorker && process.env.COOLIFY_UUID_WORKER) {
    apps.push({
      name: 'worker',
      uuid: process.env.COOLIFY_UUID_WORKER,
      imageTag,
    });
  }
  if (deployWeb && process.env.COOLIFY_UUID_WEB) {
    apps.push({
      name: 'web',
      uuid: process.env.COOLIFY_UUID_WEB,
      imageTag,
      healthUrl: process.env.WEB_VERSION_URL || undefined,
      expectedVersion,
    });
  }

  const results = await runDeployPlan({
    coolifyUrl,
    coolifyToken,
    migrate,
    apps,
  });

  writeSummary(results);
  console.log(JSON.stringify({ deployed: results }, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    const secret = process.env.COOLIFY_TOKEN;
    console.error(redact(err instanceof Error ? err.message : String(err), secret));
    process.exit(1);
  });
}
