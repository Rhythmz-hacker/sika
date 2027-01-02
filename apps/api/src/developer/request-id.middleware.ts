import { Inject, Injectable, type NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type pg from 'pg';
import { PG_POOL } from '../database/database.module.js';
import type { ApiKeyRequest } from './api-key.guard.js';

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  use(req: Request, res: Response, next: NextFunction): void {
    const incoming = req.headers['request-id'] ?? req.headers['x-request-id'];
    const requestId =
      typeof incoming === 'string' && incoming.trim().length > 0 && incoming.length <= 64
        ? incoming.trim()
        : randomUUID();

    res.setHeader('Request-Id', requestId);
    const startMs = Date.now();

    res.on('finish', () => {
      const apiCtx = (req as ApiKeyRequest).apiContext;
      const durationMs = Math.max(0, Date.now() - startMs);
      const path = (req.originalUrl || req.url).split('?')[0]!;
      const rawIdem = req.headers['idempotency-key'];
      const idempotencyKey =
        typeof rawIdem === 'string' && rawIdem.trim().length > 0 ? rawIdem.trim() : null;

      this.pool
        .query(
          `INSERT INTO sika.api_request_logs
             (organization_id, api_key_id, livemode, method, path, status_code, duration_ms, idempotency_key, request_id, ip)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::inet)`,
          [
            apiCtx?.organizationId ?? null,
            apiCtx?.apiKeyId ?? null,
            apiCtx?.livemode ?? null,
            req.method,
            path,
            res.statusCode,
            durationMs,
            idempotencyKey,
            requestId,
            req.ip ?? null,
          ],
        )
        .catch(() => undefined);
    });

    next();
  }
}
