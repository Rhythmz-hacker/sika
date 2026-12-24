import { Inject, Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import type pg from 'pg';
import type { Redis } from 'ioredis';
import { withTransaction } from '@sika/ledger';
import { PG_POOL } from '../database/database.module.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

export type BreakerState = 'closed' | 'open' | 'half_open';

export interface BreakerSnapshot {
  state: BreakerState;
  failureCount: number;
  openedAt?: number;
  cooldownUntil?: number;
  halfOpenInFlight?: boolean;
}

@Injectable()
export class CircuitBreakerService {
  readonly failureThreshold: number;
  readonly windowSeconds: number;
  readonly cooldownSeconds: number;

  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {
    this.failureThreshold = Number(process.env.BREAKER_FAILURE_THRESHOLD ?? 5);
    this.windowSeconds = Number(process.env.BREAKER_WINDOW_SECONDS ?? 300);
    this.cooldownSeconds = Number(process.env.BREAKER_COOLDOWN_SECONDS ?? 60);
  }

  private stateKey(providerId: string, rail: string): string {
    return `sika:breaker:${providerId}:${rail}`;
  }

  private failKey(providerId: string, rail: string): string {
    return `sika:breaker:failures:${providerId}:${rail}`;
  }

  async getSnapshot(providerId: string, providerCode: string, rail: string): Promise<BreakerSnapshot> {
    const raw = await this.redis.get(this.stateKey(providerId, rail));
    if (!raw) {
      const fails = Number((await this.redis.get(this.failKey(providerId, rail))) ?? 0);
      return { state: 'closed', failureCount: fails };
    }
    const snap = JSON.parse(raw) as BreakerSnapshot;
    if (snap.state === 'open' && snap.cooldownUntil && Date.now() >= snap.cooldownUntil) {
      const next: BreakerSnapshot = {
        ...snap,
        state: 'half_open',
        halfOpenInFlight: false,
      };
      await this.redis.set(this.stateKey(providerId, rail), JSON.stringify(next));
      await this.recordStateChange(providerId, providerCode, rail, 'open', 'half_open', 'Cooldown elapsed; entering half-open probe', snap.failureCount);
      return next;
    }
    return snap;
  }

  async canAttempt(
    providerId: string,
    providerCode: string,
    rail: string,
  ): Promise<{ allowed: boolean; state: BreakerState }> {
    const snap = await this.getSnapshot(providerId, providerCode, rail);
    if (snap.state === 'closed') {
      return { allowed: true, state: 'closed' };
    }
    if (snap.state === 'open') {
      return { allowed: false, state: 'open' };
    }
    // half_open: allow a single probe at a time
    if (snap.halfOpenInFlight) {
      return { allowed: false, state: 'half_open' };
    }
    const claimed: BreakerSnapshot = { ...snap, halfOpenInFlight: true };
    await this.redis.set(this.stateKey(providerId, rail), JSON.stringify(claimed));
    return { allowed: true, state: 'half_open' };
  }

  async recordSuccess(providerId: string, providerCode: string, rail: string): Promise<void> {
    const snap = await this.getSnapshot(providerId, providerCode, rail);
    await this.redis.del(this.failKey(providerId, rail));
    if (snap.state !== 'closed') {
      await this.redis.set(
        this.stateKey(providerId, rail),
        JSON.stringify({ state: 'closed', failureCount: 0 } satisfies BreakerSnapshot),
      );
      await this.recordStateChange(
        providerId,
        providerCode,
        rail,
        snap.state,
        'closed',
        'Half-open probe succeeded; circuit closed',
        0,
      );
      await this.pool.query(
        `UPDATE sika.provider_incidents
         SET resolved_at = now()
         WHERE provider_id = $1 AND resolved_at IS NULL AND title LIKE $2`,
        [providerId, `%[${rail}]%`],
      );
    }
  }

  async recordFailure(
    providerId: string,
    providerCode: string,
    rail: string,
    reason: string,
    thresholdOverride?: number,
  ): Promise<BreakerSnapshot> {
    const threshold = thresholdOverride ?? this.failureThreshold;
    const snap = await this.getSnapshot(providerId, providerCode, rail);

    const fk = this.failKey(providerId, rail);
    const count = await this.redis.incr(fk);
    if (count === 1) {
      await this.redis.expire(fk, this.windowSeconds);
    }

    if (snap.state === 'half_open' || count >= threshold) {
      const now = Date.now();
      const next: BreakerSnapshot = {
        state: 'open',
        failureCount: count,
        openedAt: now,
        cooldownUntil: now + this.cooldownSeconds * 1000,
        halfOpenInFlight: false,
      };
      await this.redis.set(this.stateKey(providerId, rail), JSON.stringify(next));
      if (snap.state !== 'open') {
        await this.recordStateChange(providerId, providerCode, rail, snap.state, 'open', reason, count);
        await this.pool.query(
          `INSERT INTO sika.provider_incidents (provider_id, title, severity)
           VALUES ($1, $2, 'major')`,
          [providerId, `Auto breaker opened [${rail}]: ${reason.slice(0, 120)}`],
        );
      }
      return next;
    }

    return { state: 'closed', failureCount: count };
  }

  async manualReset(
    providerId: string,
    rail: string,
    staffUserId: string,
    reason: string,
  ): Promise<{ providerId: string; rail: string; state: 'closed' }> {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    const provRes = await this.pool.query<{ code: string }>(
      `SELECT code FROM sika.providers WHERE id = $1`,
      [providerId],
    );
    if (provRes.rowCount === 0) throw new NotFoundException('Provider not found');
    const providerCode = provRes.rows[0]!.code;

    const prev = await this.getSnapshot(providerId, providerCode, rail);
    await this.redis.del(this.failKey(providerId, rail));
    await this.redis.set(
      this.stateKey(providerId, rail),
      JSON.stringify({ state: 'closed', failureCount: 0 } satisfies BreakerSnapshot),
    );

    await withTransaction(this.pool, async (client) => {
      await client.query(
        `INSERT INTO sika.provider_breaker_events
           (provider_id, provider_code, rail, from_state, to_state, reason, failure_count)
         VALUES ($1, $2, $3::sika.rail_code, $4, 'closed', $5, 0)`,
        [providerId, providerCode, rail, prev.state, `Manual reset: ${reason.trim()}`],
      );
      await client.query(
        `UPDATE sika.provider_incidents
         SET resolved_at = now()
         WHERE provider_id = $1 AND resolved_at IS NULL AND title LIKE $2`,
        [providerId, `%[${rail}]%`],
      );
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, 'control.provider_method_breaker_reset', 'provider', $2, $3::jsonb, $4::jsonb)`,
        [
          staffUserId,
          providerId,
          JSON.stringify({ rail, state: prev.state }),
          JSON.stringify({ rail, state: 'closed', reason: reason.trim() }),
        ],
      );
    });

    return { providerId, rail, state: 'closed' };
  }

  async listStatesAndEvents() {
    const [combosRes, eventsRes] = await Promise.all([
      this.pool.query<{
        provider_id: string;
        provider_code: string;
        provider_name: string;
        provider_active: boolean;
        rail: string;
      }>(
        `SELECT p.id AS provider_id, p.code AS provider_code, p.name AS provider_name,
                p.active AS provider_active, pr.rail::text AS rail
         FROM sika.provider_rails pr
         JOIN sika.providers p ON p.id = pr.provider_id
         WHERE pr.active = true
         ORDER BY pr.rail ASC, p.code ASC`,
      ),
      this.pool.query(
        `SELECT id, provider_id, provider_code, rail::text AS rail,
                from_state, to_state, reason, failure_count, created_at
         FROM sika.provider_breaker_events
         ORDER BY created_at DESC
         LIMIT 30`,
      ),
    ]);

    const states = await Promise.all(
      combosRes.rows.map(async (row) => {
        const snap = await this.getSnapshot(row.provider_id, row.provider_code, row.rail);
        return {
          ...row,
          breakerState: snap.state,
          failureCount: snap.failureCount,
          cooldownUntil: snap.cooldownUntil ?? null,
        };
      }),
    );

    return {
      states,
      events: eventsRes.rows,
    };
  }

  private async recordStateChange(
    providerId: string,
    providerCode: string,
    rail: string,
    fromState: BreakerState,
    toState: BreakerState,
    reason: string,
    failureCount: number,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO sika.provider_breaker_events
         (provider_id, provider_code, rail, from_state, to_state, reason, failure_count)
       VALUES ($1, $2, $3::sika.rail_code, $4, $5, $6, $7)`,
      [providerId, providerCode, rail, fromState, toState, reason, failureCount],
    );
  }
}
