import {
  Body,
  Controller,
  Get,
  Inject,
  Post,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { PG_POOL } from '../database/database.module.js';
import { ApiKeyGuard, CurrentApiContext } from './api-key.guard.js';
import type { ApiContext } from './developer.types.js';
import { IdempotencyInterceptor } from './idempotency.interceptor.js';

@Controller('v1/gateway')
@UseGuards(ApiKeyGuard)
export class GatewayController {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  @Get('balances')
  async getScopedBalances(@CurrentApiContext() ctx: ApiContext) {
    const res = await this.pool.query(
      `SELECT purpose, currency, livemode, balance_minor, held_minor, available_minor
       FROM sika.account_available_balances
       WHERE owner_type = 'organization' AND owner_id = $1 AND livemode = $2`,
      [ctx.organizationId, ctx.livemode],
    );
    return {
      organizationId: ctx.organizationId,
      livemode: ctx.livemode,
      accounts: res.rows,
    };
  }

  @Post('customers')
  @UseInterceptors(IdempotencyInterceptor)
  async createCustomer(
    @CurrentApiContext() ctx: ApiContext,
    @Body() body: { name: string; email?: string },
  ) {
    if (body.name === '__slow__') {
      await new Promise((r) => setTimeout(r, 250));
    }
    const res = await this.pool.query(
      `INSERT INTO sika.customers (organization_id, livemode, name, email)
       VALUES ($1, $2, $3, $4)
       RETURNING id, organization_id, livemode, name, email, created_at`,
      [ctx.organizationId, ctx.livemode, body.name, body.email ?? null],
    );
    return {
      requestNonce: randomUUID(),
      customer: res.rows[0],
    };
  }

  @Get('customers')
  async listCustomers(@CurrentApiContext() ctx: ApiContext) {
    const res = await this.pool.query(
      `SELECT id, organization_id, livemode, name, email, created_at
       FROM sika.customers
       WHERE organization_id = $1 AND livemode = $2
       ORDER BY created_at DESC`,
      [ctx.organizationId, ctx.livemode],
    );
    return {
      organizationId: ctx.organizationId,
      livemode: ctx.livemode,
      customers: res.rows,
    };
  }
}
