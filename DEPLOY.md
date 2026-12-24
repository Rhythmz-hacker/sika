# Deploying Sika to Coolify (VPS)

This guide covers deploying `apps/api` and its backing services (PostgreSQL 16, Redis 7, MinIO) on a VPS managed by **Coolify**.

---

## 1. Environment Variables & Secrets

In Coolify, set all secrets using the **Environment Variables** tab (mark secrets as sensitive). The API **refuses to start** in `NODE_ENV=production` if any secret is missing, uses a dev default, or if `OTP_CONSOLE_STUB=true`.

| Variable | Secret? | Description | How to Generate |
|---|---|---|---|
| `NODE_ENV` | No | Must be `production` | Literal: `production` |
| `PORT` | No | HTTP listen port | Literal: `4000` |
| `DATABASE_URL` | **Yes** | Runtime Postgres URL as least-privilege role `sika_app` | `postgresql://sika_app:<SIKA_APP_PASS>@<PG_HOST>:5432/sika` |
| `MIGRATION_DATABASE_URL` | **Yes** | Owner Postgres URL used **only** for one-off migrations & monthly partition jobs | `postgresql://sika:<SIKA_OWNER_PASS>@<PG_HOST>:5432/sika` |
| `REDIS_URL` | **Yes** | Redis 7 connection string (with password if enabled) | `redis://:<REDIS_PASS>@<REDIS_HOST>:6379` |
| `ENCRYPTION_KEY_HEX` | **Yes** | 32-byte AES-256-GCM key (64 hex chars) for Ghana Card & account numbers | `openssl rand -hex 32` |
| `HASH_PEPPER` | **Yes** | Keyed HMAC-SHA256 pepper for blind indexes & OTP hashes | `openssl rand -base64 32` |
| `JWT_ACCESS_SECRET` | **Yes** | HS256 signing key for 15-minute access tokens | `openssl rand -base64 32` |
| `JWT_REFRESH_SECRET` | **Yes** | Secret for refresh session tokens | `openssl rand -base64 32` |
| `MINIO_ENDPOINT` | No | Internal Coolify URL for MinIO S3 API | e.g. `http://sika-minio:9000` |
| `MINIO_ACCESS_KEY` | **Yes** | MinIO root/service access key | `openssl rand -hex 16` |
| `MINIO_SECRET_KEY` | **Yes** | MinIO secret key | `openssl rand -base64 32` |
| `MINIO_BUCKET` | No | Private bucket for KYC documents | Literal: `sika-kyc` |
| `CONSUMER_WALLET_LIVE_ENABLED` | No | Feature flag; **must stay `false`** until e-money licence | Literal: `false` |
| `OTP_CONSOLE_STUB` | No | Must be omitted or `false` (app refuses to start if `true` in prod) | Literal: `false` |

Generate strong passwords for PostgreSQL (`sika` and `sika_app`) and Redis with:
```bash
openssl rand -base64 24
```

---

## 2. Coolify Setup Steps

### Step 1: Create Project & Backing Services
Create a Coolify project (e.g. `sika-dev` or `sika-prod`) and add three services on the same Docker network:

1. **PostgreSQL 16**:
   - Database name: `sika`
   - User (owner): `sika` with a strong generated password.
   - Note the internal hostname (e.g. `sika-postgres`).
2. **Redis 7**:
   - Enable password authentication (`requirepass`) and note the internal `REDIS_URL`.
3. **MinIO**:
   - Set `MINIO_ROOT_USER` (`MINIO_ACCESS_KEY`) and `MINIO_ROOT_PASSWORD` (`MINIO_SECRET_KEY`).
   - Keep port `9000` internal (not exposed publicly). `StorageService` automatically creates the private `sika-kyc` bucket on first upload.

### Step 2: Set Up the Separate Migration Service (`sika-migrate`)
Never give `MIGRATION_DATABASE_URL` to the `sika-api` container. `sika-api` only connects as `sika_app` (`DATABASE_URL`). Instead, create a dedicated one-off migration service in Coolify:

1. In Coolify, click **New Resource → Application → Private Repository (GitHub App / Deploy Key)**.
2. Name it `sika-migrate`, select `Rhythmz-hacker/sika`, branch **`dev`**.
3. Build Pack: **Dockerfile**
   - Dockerfile Location: `infra/coolify/Dockerfile.migrate`
   - Docker Build Context: `.` (repository root)
4. Environment Variables (set **only** these two):
   - `NODE_ENV=production`
   - `MIGRATION_DATABASE_URL=postgresql://sika:<SIKA_OWNER_PASS>@<PG_HOST>:5432/sika`
5. In Coolify **Settings → Restart Policy**, set restart policy to `no` / one-off (it exits `0` once migrations finish).
6. Run `sika-migrate` **before** deploying `sika-api` whenever a commit adds a file under `migrations/`.
   - **Zero-downtime safety**: `sika-api` checks `sika.schema_migrations` against the `migrations/` folder baked into its image. If `sika.schema_migrations` is behind, `GET /health` returns **HTTP 503** (`migrations: "behind"`) and `/v1/*` refuses to serve traffic, so Coolify keeps the previous healthy container running until `sika-migrate` finishes.
7. After `0003_app_role.sql` runs on initial setup, rotate the `sika_app` password in PostgreSQL so it does not use the dev password:
   ```sql
   ALTER ROLE sika_app WITH PASSWORD '<SIKA_APP_PASS>';
   ```
   Make sure `DATABASE_URL` on `sika-api` uses `<SIKA_APP_PASS>`.

### Step 3: Add the API Application from GitHub
1. In Coolify, click **New Resource → Application → Private Repository (GitHub App / Deploy Key)**.
2. Select repository `Rhythmz-hacker/sika` and branch **`dev`** (promote to `pre-prod` / `main` later).
3. Build Pack: **Dockerfile**
   - Dockerfile Location: `infra/coolify/Dockerfile.api`
   - Docker Build Context: `.` (repository root)
4. Port: `4000`
5. Healthcheck: Coolify automatically uses the `HEALTHCHECK` in `Dockerfile.api` (`GET /health`, returns `200` when Postgres and Redis are up, `503` if either is down).
6. Paste all environment variables from Section 1 (`NODE_ENV=production`, `DATABASE_URL` using `sika_app`, `REDIS_URL`, `MINIO_*`, and generated secrets).
7. Deploy.

### Step 4: Configure Domain & TLS
1. In the API resource's **Domains** field, set your API domain (e.g. `https://api-dev.yourdomain.com`).
2. Coolify's Traefik proxy will automatically provision a Let's Encrypt TLS certificate and route HTTPS traffic to container port `4000`.
3. Verify deployment:
   ```bash
   curl -i https://api-dev.yourdomain.com/health
   # Expected: HTTP/2 200  {"status":"ok","db":"up","redis":"up","migrations":"up"}
   ```
