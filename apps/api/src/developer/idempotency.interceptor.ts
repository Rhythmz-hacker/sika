import {
  BadRequestException,
  type CallHandler,
  ConflictException,
  type ExecutionContext,
  HttpException,
  Inject,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Response } from 'express';
import type pg from 'pg';
import { catchError, from, mergeMap, of, type Observable, throwError } from 'rxjs';
import { PG_POOL } from '../database/database.module.js';
import type { ApiKeyRequest } from './api-key.guard.js';

function canonicalHash(method: string, path: string, body: unknown): string {
  const payload = JSON.stringify({ method, path, body: body ?? null });
  return createHash('sha256').update(payload).digest('hex');
}

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const http = context.switchToHttp();
    const req = http.getRequest<ApiKeyRequest>();
    const res = http.getResponse<Response>();

    const apiCtx = req.apiContext;
    if (!apiCtx) {
      throw new BadRequestException('API key context required for idempotent endpoint');
    }

    const rawKey = req.headers['idempotency-key'];
    const idempotencyKey = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (!idempotencyKey) {
      throw new BadRequestException('Idempotency-Key header is required');
    }

    const method = req.method;
    const path = req.originalUrl.split('?')[0]!;
    const requestHash = canonicalHash(method, path, req.body);

    // Clean up expired entry if > 24h old
    await this.pool.query(
      `DELETE FROM sika.idempotency_keys
       WHERE organization_id = $1 AND livemode = $2 AND key = $3 AND expires_at <= now()`,
      [apiCtx.organizationId, apiCtx.livemode, idempotencyKey],
    );

    const inserted = await this.pool.query(
      `INSERT INTO sika.idempotency_keys
         (organization_id, livemode, key, request_method, request_path, request_hash, locked_until, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, now() + interval '30 seconds', now() + interval '24 hours')
       ON CONFLICT (organization_id, livemode, key) DO NOTHING
       RETURNING key`,
      [apiCtx.organizationId, apiCtx.livemode, idempotencyKey, method, path, requestHash],
    );

    if (inserted.rowCount === 0) {
      const existingRes = await this.pool.query(
        `SELECT request_method, request_path, request_hash, locked_until, response_status, response_body
         FROM sika.idempotency_keys
         WHERE organization_id = $1 AND livemode = $2 AND key = $3`,
        [apiCtx.organizationId, apiCtx.livemode, idempotencyKey],
      );

      if (existingRes.rowCount && existingRes.rowCount > 0) {
        const existing = existingRes.rows[0]!;
        if (
          existing.request_hash !== requestHash ||
          existing.request_method !== method ||
          existing.request_path !== path
        ) {
          throw new HttpException(
            'Idempotency-Key already used with a different request body or path',
            422,
          );
        }

        if (existing.response_status !== null) {
          res.status(existing.response_status as number);
          res.setHeader('Idempotent-Replayed', 'true');
          return of(existing.response_body);
        }

        if (
          existing.locked_until &&
          new Date(existing.locked_until as string).getTime() > Date.now()
        ) {
          throw new ConflictException('Request with this Idempotency-Key is still in progress');
        }
      }
    }

    return next.handle().pipe(
      mergeMap((body) =>
        from(
          this.pool
            .query(
              `UPDATE sika.idempotency_keys
               SET response_status = $1, response_body = $2::jsonb, locked_until = NULL
               WHERE organization_id = $3 AND livemode = $4 AND key = $5`,
              [
                res.statusCode || 200,
                JSON.stringify(body ?? null),
                apiCtx.organizationId,
                apiCtx.livemode,
                idempotencyKey,
              ],
            )
            .then(() => body),
        ),
      ),
      catchError((err) =>
        from(
          this.pool
            .query(
              `DELETE FROM sika.idempotency_keys
               WHERE organization_id = $1 AND livemode = $2 AND key = $3 AND response_status IS NULL`,
              [apiCtx.organizationId, apiCtx.livemode, idempotencyKey],
            )
            .catch(() => undefined),
        ).pipe(mergeMap(() => throwError(() => err))),
      ),
    );
  }
}
