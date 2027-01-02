import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface.js';

/**
 * Builds NestJS CORS options from an allowlist of origins (e.g. CORS_ALLOWED_ORIGINS).
 * Requests with no Origin header (server-to-server, healthchecks, curl) are allowed;
 * browser requests from any unlisted Origin are refused without Access-Control-Allow-Origin.
 */
export function createCorsOptions(allowedOrigins: string[]): CorsOptions {
  const allowSet = new Set(
    allowedOrigins.map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean),
  );

  return {
    origin(origin, callback) {
      if (!origin) {
        callback(null, true);
        return;
      }
      const normalized = origin.trim().replace(/\/+$/, '');
      if (allowSet.has(normalized)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Idempotency-Key',
      'X-CSRF-Token',
      'X-Request-Id',
    ],
    exposedHeaders: ['Request-Id', 'Retry-After'],
  };
}
