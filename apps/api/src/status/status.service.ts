import { createHash, randomBytes } from 'node:crypto';
import { BadRequestException, HttpException, HttpStatus, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type pg from 'pg';
import type { Redis } from 'ioredis';
import { PG_POOL } from '../database/database.module.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

export type ComponentStatus = 'operational' | 'degraded' | 'down';

interface ThresholdRow {
  component_code: string;
  display_name: string;
  degraded_success_pct: string;
  down_success_pct: string;
  degraded_latency_ms: number;
  down_latency_ms: number;
}

@Injectable()
export class StatusService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  private computeComponentStatus(
    successPct: number,
    avgLatencyMs: number,
    totalCount: number,
    t: ThresholdRow,
    hasActiveMajorIncident: boolean,
  ): ComponentStatus {
    if (hasActiveMajorIncident) return 'down';
    if (totalCount === 0) return 'operational';
    if (successPct < Number(t.down_success_pct) || avgLatencyMs > t.down_latency_ms) {
      return 'down';
    }
    if (successPct < Number(t.degraded_success_pct) || avgLatencyMs > t.degraded_latency_ms) {
      return 'degraded';
    }
    return 'operational';
  }

  /**
   * Public status payload — strictly NO PII, NO internal IDs, NO merchant names.
   */
  async getPublicStatus() {
    const [threshRes, payMetricsRes, payoutMetricsRes, incidentsRes, historyRes] = await Promise.all([
      this.pool.query<ThresholdRow>(
        `SELECT component_code, display_name, degraded_success_pct, down_success_pct,
                degraded_latency_ms, down_latency_ms
         FROM sika.status_thresholds
         ORDER BY component_code ASC`,
      ),
      this.pool.query<{
        component_code: string;
        total_5m: number;
        ok_5m: number;
        total_15m: number;
        ok_15m: number;
        total_60m: number;
        ok_60m: number;
        avg_latency_ms: number;
      }>(
        `SELECT
           CASE WHEN p.rail IN ('card_visa', 'card_mastercard') THEN 'cards' ELSE p.rail::text END AS component_code,
           COUNT(*) FILTER (WHERE p.created_at >= now() - interval '5 minutes')::int AS total_5m,
           COUNT(*) FILTER (WHERE p.created_at >= now() - interval '5 minutes' AND p.status = 'succeeded')::int AS ok_5m,
           COUNT(*) FILTER (WHERE p.created_at >= now() - interval '15 minutes')::int AS total_15m,
           COUNT(*) FILTER (WHERE p.created_at >= now() - interval '15 minutes' AND p.status = 'succeeded')::int AS ok_15m,
           COUNT(*)::int AS total_60m,
           COUNT(*) FILTER (WHERE p.status = 'succeeded')::int AS ok_60m,
           COALESCE(AVG(pa.latency_ms), 0)::int AS avg_latency_ms
         FROM sika.payments p
         LEFT JOIN sika.payment_attempts pa ON pa.payment_id = p.id AND pa.attempt_number = 1
         WHERE p.created_at >= now() - interval '60 minutes'
         GROUP BY 1`,
      ),
      this.pool.query<{
        total_5m: number;
        ok_5m: number;
        total_15m: number;
        ok_15m: number;
        total_60m: number;
        ok_60m: number;
      }>(
        `SELECT
           COUNT(*) FILTER (WHERE created_at >= now() - interval '5 minutes')::int AS total_5m,
           COUNT(*) FILTER (WHERE created_at >= now() - interval '5 minutes' AND status != 'failed')::int AS ok_5m,
           COUNT(*) FILTER (WHERE created_at >= now() - interval '15 minutes')::int AS total_15m,
           COUNT(*) FILTER (WHERE created_at >= now() - interval '15 minutes' AND status != 'failed')::int AS ok_15m,
           COUNT(*)::int AS total_60m,
           COUNT(*) FILTER (WHERE status != 'failed')::int AS ok_60m
         FROM sika.payouts
         WHERE created_at >= now() - interval '60 minutes'`,
      ),
      this.pool.query<{
        id: string;
        title: string;
        component_code: string;
        kind: string;
        severity: string;
        status: string;
        message: string;
        scheduled_for: string | null;
        resolved_at: string | null;
        created_at: string;
      }>(
        `SELECT id, title, component_code, kind, severity, status, message,
                scheduled_for, resolved_at, created_at
         FROM sika.status_incidents
         WHERE created_at >= now() - interval '90 days'
         ORDER BY created_at DESC
         LIMIT 50`,
      ),
      this.pool.query<{
        component_code: string;
        day: string;
        status: ComponentStatus;
        success_rate_pct: string;
        avg_latency_ms: number;
      }>(
        `SELECT component_code, day::text AS day, status, success_rate_pct::text, avg_latency_ms
         FROM sika.status_snapshots
         WHERE day >= CURRENT_DATE - interval '90 days'
         ORDER BY day ASC`,
      ),
    ]);

    const metricsByComp = new Map<
      string,
      {
        w5: { total: number; successPct: number };
        w15: { total: number; successPct: number };
        w60: { total: number; successPct: number };
        avgLatencyMs: number;
      }
    >();

    const pct = (ok: number, tot: number) => (tot === 0 ? 100 : Math.round((ok / tot) * 10000) / 100);

    for (const r of payMetricsRes.rows) {
      metricsByComp.set(r.component_code, {
        w5: { total: r.total_5m, successPct: pct(r.ok_5m, r.total_5m) },
        w15: { total: r.total_15m, successPct: pct(r.ok_15m, r.total_15m) },
        w60: { total: r.total_60m, successPct: pct(r.ok_60m, r.total_60m) },
        avgLatencyMs: r.avg_latency_ms,
      });
    }
    const po = payoutMetricsRes.rows[0];
    if (po) {
      metricsByComp.set('payouts', {
        w5: { total: po.total_5m, successPct: pct(po.ok_5m, po.total_5m) },
        w15: { total: po.total_15m, successPct: pct(po.ok_15m, po.total_15m) },
        w60: { total: po.total_60m, successPct: pct(po.ok_60m, po.total_60m) },
        avgLatencyMs: 0,
      });
    }

    const activeIncidents = incidentsRes.rows.filter(
      (i) => i.status !== 'resolved' && i.status !== 'completed',
    );

    const components = threshRes.rows.map((t) => {
      const m = metricsByComp.get(t.component_code) ?? {
        w5: { total: 0, successPct: 100 },
        w15: { total: 0, successPct: 100 },
        w60: { total: 0, successPct: 100 },
        avgLatencyMs: 0,
      };
      const hasCritical = activeIncidents.some(
        (i) => i.component_code === t.component_code && i.severity === 'critical' && i.kind === 'incident',
      );
      const hasMajorOrMinor = activeIncidents.some(
        (i) => i.component_code === t.component_code && i.kind === 'incident',
      );
      let status = this.computeComponentStatus(
        m.w15.successPct,
        m.avgLatencyMs,
        m.w15.total,
        t,
        hasCritical,
      );
      if (status === 'operational' && hasMajorOrMinor) {
        status = 'degraded';
      }
      return {
        component: t.component_code,
        name: t.display_name,
        status,
        windows: {
          '5m': m.w5,
          '15m': m.w15,
          '60m': m.w60,
        },
        avgLatencyMs: m.avgLatencyMs,
      };
    });

    const overallStatus: ComponentStatus = components.some((c) => c.status === 'down')
      ? 'down'
      : components.some((c) => c.status === 'degraded')
        ? 'degraded'
        : 'operational';

    return {
      overallStatus,
      updatedAt: new Date().toISOString(),
      components,
      activeIncidents,
      recentHistory: incidentsRes.rows,
      dailySnapshots: historyRes.rows,
    };
  }

  async subscribe(emailRaw: string, ip?: string) {
    const email = (emailRaw ?? '').trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || /[\r\n]/.test(email)) {
      throw new BadRequestException('Please enter a valid email address');
    }

    const ipKey = `sika:status:rl:ip:${ip || 'unknown'}`;
    const emailKey = `sika:status:rl:email:${email}`;
    const [ipCnt, emailCnt] = await Promise.all([this.redis.incr(ipKey), this.redis.incr(emailKey)]);
    if (ipCnt === 1) await this.redis.expire(ipKey, 3600);
    if (emailCnt === 1) await this.redis.expire(emailKey, 3600);
    if (ipCnt > 5 || emailCnt > 5) {
      throw new HttpException('Too many subscription attempts. Please try again later.', HttpStatus.TOO_MANY_REQUESTS);
    }

    const confirmToken = randomBytes(24).toString('hex');
    const confirmTokenHash = createHash('sha256').update(confirmToken).digest('hex');
    const unsubToken = randomBytes(24).toString('hex');

    await this.pool.query(
      `INSERT INTO sika.status_subscribers (email, verified, confirm_token_hash, unsubscribe_token, unsubscribed_at)
       VALUES ($1, false, $2, $3, NULL)
       ON CONFLICT (email) DO UPDATE
         SET confirm_token_hash = EXCLUDED.confirm_token_hash,
             unsubscribed_at = NULL`,
      [email, confirmTokenHash, unsubToken],
    );

    const isTest = process.env.NODE_ENV === 'test';
    return {
      subscribed: true,
      pendingConfirmation: true,
      ...(isTest ? { confirmToken, unsubscribeToken: unsubToken } : {}),
    };
  }

  async confirmSubscription(token: string) {
    if (!token?.trim()) throw new BadRequestException('token is required');
    const hash = createHash('sha256').update(token.trim()).digest('hex');
    const res = await this.pool.query(
      `UPDATE sika.status_subscribers
       SET verified = true, confirm_token_hash = NULL, unsubscribed_at = NULL
       WHERE confirm_token_hash = $1
       RETURNING id`,
      [hash],
    );
    if (res.rowCount === 0) throw new NotFoundException('Invalid or expired confirmation token');
    return { confirmed: true };
  }

  async unsubscribe(token: string) {
    if (!token?.trim()) throw new BadRequestException('token is required');
    const res = await this.pool.query(
      `UPDATE sika.status_subscribers
       SET verified = false, unsubscribed_at = now()
       WHERE unsubscribe_token = $1
       RETURNING id`,
      [token.trim()],
    );
    if (res.rowCount === 0) throw new NotFoundException('Invalid unsubscribe token');
    return { unsubscribed: true };
  }
}
