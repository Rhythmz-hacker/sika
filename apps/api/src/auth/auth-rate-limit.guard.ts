import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.module.js';

const AUTH_IP_LIMIT = Number(process.env.AUTH_IP_RATE_LIMIT ?? 30);
const AUTH_IP_WINDOW_SECONDS = 60;

@Injectable()
export class AuthRateLimitGuard implements CanActivate {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `ratelimit:auth:ip:${ip}`;
    const count = await this.redis.incr(key);
    if (count === 1) {
      await this.redis.expire(key, AUTH_IP_WINDOW_SECONDS);
    }
    if (count > AUTH_IP_LIMIT) {
      throw new HttpException(
        'Too many authentication requests from this IP. Please try again in a minute.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
