# Sika Deployment Guide (GitHub Actions + GHCR + Coolify)

Every push to `dev` runs tests in GitHub Actions, builds `linux/amd64` Docker images on GitHub's runners, pushes them to GitHub Container Registry (`ghcr.io`), and triggers Coolify to pull and swap the prebuilt images. Coolify never builds the monorepo on the VPS.

- **Targeted Coolify version:** `4.7.13` (`POST /api/v1/deploy` with `404/405` `GET` fallback).
- **Zero-downtime health checks:**
  - `sika-api`: `/health` (returns `200` + `{ version: "<sha>" }`, or `503` if Postgres/Redis/migrations are behind).
  - `sika-web`: `/api/version` (returns `200` + `{ version: "<sha>" }`).
  - Coolify keeps the old container serving until the new container passes its health check, and both `api` and `worker` drain in-flight work on `SIGTERM` (within 20 s).

---

## One-Time Setup (Click by Click)

### a) Give Coolify Dashboard an HTTPS Address
1. In your DNS provider, create an `A` record pointing `coolify.munpesa.com` to your VPS IP.
2. Open Coolify → **Settings** → **Configuration** → **Instance Domain**, set `https://coolify.munpesa.com`, and save.
3. Wait until `https://coolify.munpesa.com` loads with a valid TLS padlock. Never send `COOLIFY_TOKEN` over plain `http://IP:8000`.

### b) Create a Coolify Deploy API Token
1. In Coolify → **Settings** → **API**, enable **API Access**.
2. Go to **Keys & Tokens** → **API Tokens** → **Create New Token**.
3. Name it `github-deploy`, select **deploy** permission only (not root/admin), and copy the token once.

### c) Allow the Server to Pull Private Images from GHCR
1. On GitHub → **Settings** (your user profile) → **Developer settings** → **Personal access tokens** → **Tokens (classic)** → **Generate new token (classic)**.
2. Select **ONLY** `read:packages`. Give it a descriptive name (e.g. `sika-vps-ghcr-pull`) and copy it.
3. In Coolify → **Servers** → your VPS → **Terminal**, run once:
   ```bash
   docker login ghcr.io -u Rhythmz-hacker
   ```
   Paste the classic PAT when prompted for the password.

### d) Create the 4 "Docker Image" Resources in Coolify
Create **new** resources of type **Docker Image** (not Git Repository) in your Sika project:

| Resource Name | Image | Tag | Port | Health Check Path | Start Command Override |
| --- | --- | --- | --- | --- | --- |
| `sika-migrate-img` | `ghcr.io/rhythmz-hacker/sika-api` | `dev` | — | *(none)* | `node scripts/migrate.mjs` |
| `sika-api-img` | `ghcr.io/rhythmz-hacker/sika-api` | `dev` | `4000` | `/health` | *(default)* |
| `sika-worker-img` | `ghcr.io/rhythmz-hacker/sika-worker` | `dev` | — | *(none)* | *(default)* |
| `sika-web-img` | `ghcr.io/rhythmz-hacker/sika-web` | `dev` | `3000` | `/api/version` | *(default)* |

Copy every environment variable from the old Git-based resources to the new ones:
- **`sika-migrate-img`**: `NODE_ENV=production`, `MIGRATION_DATABASE_URL` (owner role `sika`).
- **`sika-api-img`**: `NODE_ENV=production`, `PORT=4000`, `DATABASE_URL` (`sika_app` least-privilege role), `REDIS_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `HASH_PEPPER`, `ENCRYPTION_KEY_HEX`, `MINIO_ENDPOINT`, `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY`, `MINIO_BUCKET`, `SANDBOX_CALLBACK_SECRET`, `PAYSTACK_SECRET_KEY`, `CONSUMER_WALLET_LIVE_ENABLED=false`, `APP_BASE_URL=https://sika.munpesa.com`, `CORS_ALLOWED_ORIGINS=https://sika.munpesa.com`, `PROVIDER_CALLBACK_BASE_URL=https://api.sika.munpesa.com`, `EMAIL_PROVIDER`, `EMAIL_FROM`, `EMAIL_REPLY_TO`, `SMTP_*` or `RESEND_API_KEY`, `EMAIL_ALLOWLIST`, `EMAIL_WEBHOOK_SECRET`, `SMS_PROVIDER=log`.
- **`sika-worker-img`**: `NODE_ENV=production`, `DATABASE_URL`, `MIGRATION_DATABASE_URL` (for monthly partitions), `REDIS_URL`, `ENCRYPTION_KEY_HEX`, `PAYSTACK_SECRET_KEY`, `APP_BASE_URL=https://sika.munpesa.com`, `PROVIDER_CALLBACK_BASE_URL=https://api.sika.munpesa.com`, `EMAIL_PROVIDER`, `EMAIL_FROM`, `EMAIL_REPLY_TO`, `SMTP_*` or `RESEND_API_KEY`, `EMAIL_ALLOWLIST`, `SMS_PROVIDER=log`.
- **`sika-web-img`**: `NODE_ENV=production`, `PORT=3000`, `JWT_ACCESS_SECRET`, `API_URL=https://api.sika.munpesa.com`, `NEXT_PUBLIC_API_URL=https://api.sika.munpesa.com`, `NEXT_PUBLIC_APP_URL=https://sika.munpesa.com`.

Then:
1. Turn **OFF** Auto Deploy on the old Git-based apps.
2. Move the domains (`https://api.sika.munpesa.com` → `sika-api-img`, `https://sika.munpesa.com` → `sika-web-img`).
3. Verify both respond, then delete the old Git-based apps.

### e) Add GitHub Secrets & Variables
In GitHub repo → **Settings** → **Secrets and variables** → **Actions**:

**Secrets:**
- `COOLIFY_URL` = `https://coolify.munpesa.com`
- `COOLIFY_TOKEN` = *(the deploy-only token from step b)*
- `COOLIFY_UUID_API` = *(UUID from `sika-api-img` URL)*
- `COOLIFY_UUID_WORKER` = *(UUID from `sika-worker-img` URL)*
- `COOLIFY_UUID_WEB` = *(UUID from `sika-web-img` URL)*
- `COOLIFY_UUID_MIGRATE` = *(UUID from `sika-migrate-img` URL)*

**Variables:**
- `NEXT_PUBLIC_API_URL` = `https://api.sika.munpesa.com`
- `NEXT_PUBLIC_APP_URL` = `https://sika.munpesa.com`
- `API_HEALTH_URL` = `https://api.sika.munpesa.com/health`
- `WEB_VERSION_URL` = `https://sika.munpesa.com/api/version`

### f) First Run
1. Open GitHub → **Actions** → **Deploy dev** → **Run workflow**.
2. A green run shows: `test` passed → `build` pushed `:dev` and `:sha-<7chars>` images for `api`, `worker`, `web` → `deploy` ran `migrate` first, then `api`, `worker`, `web` in parallel → smoke checks confirmed `version == <7chars>`.

---

## Migration Rule (Backward Compatibility)
Migrations run **before** the new `api`/`worker`/`web` containers start, while the old containers are still serving live traffic. Every migration **must be backward compatible** with the previous release:
1. Add new tables, nullable columns, or defaults first.
2. Never drop/rename a column or table in the same PR that removes code reading it — drop old columns in a follow-up migration after the code using them is already retired.

---

## Rollback
To roll back, open **Actions** → **Rollback** → pick the app (`all`, `api`, `worker`, or `web`) and enter the last good `sha-<7chars>` tag (for example `sha-1a2b3c4`).

---

## Troubleshooting
- **401 Unauthorized**: `COOLIFY_TOKEN` is invalid, revoked, or missing `deploy` permission.
- **404 Not Found**: One of `COOLIFY_UUID_*` does not match the Coolify resource UUID in the URL.
- **Image pull denied**: Run `docker login ghcr.io -u Rhythmz-hacker` in Coolify's server Terminal with a `read:packages` classic PAT.
- **Health check timeout**: Check container logs in Coolify — usually a missing runtime env var or a failed/pending migration.
