import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { PG_POOL } from '../database/database.module.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import type { ApiContext } from './developer.types.js';

const API_KEY_RATE_LIMIT_PER_SEC = 100;

export interface ApiKeyRequest extends Request {
  apiContext?: ApiContext;
}

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<ApiKeyRequest>();
    const res = http.getResponse<Response>();

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer sk_')) {
      throw new UnauthorizedException('Valid secret API key (Bearer sk_...) required');
    }

    const secretKey = authHeader.slice('Bearer '.length).trim();
    const secretHash = createHash('sha256').update(secretKey).digest('hex');

    const keyRes = await this.pool.query(
      `SELECT k.id, k.organization_id, k.livemode, k.scopes, k.revoked_at, o.status AS org_status
       FROM sika.api_keys k
       JOIN sika.organizations o ON o.id = k.organization_id
       WHERE k.secret_hash = $1`,
      [secretHash],
    );

    if (keyRes.rowCount === 0) {
      throw new UnauthorizedException('Invalid API key');
    }

    const row = keyRes.rows[0]!;
    if (row.revoked_at !== null) {
      throw new UnauthorizedException('API key has been revoked');
    }
    if (row.org_status === 'suspended' || row.org_status === 'closed') {
      throw new UnauthorizedException('Organization is not active');
    }
    if (row.livemode === true && row.org_status !== 'live') {
      throw new UnauthorizedException('Organization is not approved for live mode');
    }

    const apiKeyId = row.id as string;

    // Rate limit per API key: 100 requests / second
    const epochSec = Math.floor(Date.now() / 1000);
    const rateKey = `ratelimit:apikey:${apiKeyId}:${epochSec}`;
    const count = await this.redis.incr(rateKey);
    if (count === 1) {
      await this.redis.expire(rateKey, 2);
    }
    if (count > API_KEY_RATE_LIMIT_PER_SEC) {
      res.setHeader('Retry-After', '1');
      throw new HttpException('API key rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS);
    }

    req.apiContext = {
      apiKeyId,
      organizationId: row.organization_id as string,
      livemode: row.livemode as boolean,
      scopes: row.scopes as string[],
    };

    // Update last_used_at asynchronously
    this.pool
      .query(`UPDATE sika.api_keys SET last_used_at = now() WHERE id = $1`, [apiKeyId])
      .catch(() => undefined);

    return true;
  }
}

export const CurrentApiContext = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): ApiContext => {
    const req = ctx.switchToHttp().getRequest<ApiKeyRequest>();
    if (!req.apiContext) {
      throw new UnauthorizedException('Missing API context');
    }
    return req.apiContext;
  },
);
