import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type pg from 'pg';
import { Redis } from 'ioredis';
import { withTransaction } from '@sika/ledger';
import { PG_POOL } from '../database/database.module.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

@Injectable()
export class ControlOpsSysService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  // ---- Step 8: Providers & Routing ----
  async getProvidersAndRouting() {
    const [providers, routingRules, credentials, incidents] = await Promise.all([
      this.pool.query(`SELECT id, code, name, active, created_at FROM sika.providers ORDER BY code ASC`),
      this.pool.query(
        `SELECT rr.id, rr.rail, rr.provider_id, p.code AS provider_code, rr.priority, rr.traffic_percent, rr.active
         FROM sika.routing_rules rr JOIN sika.providers p ON p.id = rr.provider_id
         ORDER BY rr.rail ASC, rr.priority ASC`,
      ),
      this.pool.query(
        `SELECT pc.id, pc.provider_id, p.code AS provider_code, pc.livemode, pc.kms_key_id AS label, pc.rotated_at
         FROM sika.provider_credentials pc JOIN sika.providers p ON p.id = pc.provider_id
         ORDER BY pc.rotated_at DESC`,
      ),
      this.pool.query(
        `SELECT pi.id, pi.provider_id, p.code AS provider_code, pi.title, pi.severity,
                CASE WHEN pi.resolved_at IS NULL THEN 'open' ELSE 'resolved' END AS status,
                pi.started_at AS opened_at, pi.resolved_at
         FROM sika.provider_incidents pi JOIN sika.providers p ON p.id = pi.provider_id
         ORDER BY pi.started_at DESC LIMIT 30`,
      ),
    ]);
    return {
      providers: providers.rows,
      routingRules: routingRules.rows,
      credentials: credentials.rows,
      incidents: incidents.rows,
    };
  }

  async updateRoutingRule(
    ruleId: string,
    staffUserId: string,
    body: { priority?: number; trafficPercent?: number; active?: boolean; reason: string },
  ) {
    if (!body.reason?.trim()) throw new BadRequestException('reason is required');
    return withTransaction(this.pool, async (client) => {
      const cur = await client.query(`SELECT id, priority, traffic_percent, active FROM sika.routing_rules WHERE id = $1 FOR UPDATE`, [ruleId]);
      if (cur.rowCount === 0) throw new NotFoundException('Routing rule not found');
      const nextPriority = body.priority ?? cur.rows[0]!.priority;
      const nextTraffic = body.trafficPercent ?? cur.rows[0]!.traffic_percent;
      const nextActive = body.active ?? cur.rows[0]!.active;
      await client.query(
        `UPDATE sika.routing_rules SET priority = $1, traffic_percent = $2, active = $3 WHERE id = $4`,
        [nextPriority, nextTraffic, nextActive, ruleId],
      );
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, 'control.routing_rule_updated', 'routing_rule', $2, $3::jsonb, $4::jsonb)`,
        [
          staffUserId,
          ruleId,
          JSON.stringify(cur.rows[0]),
          JSON.stringify({ priority: nextPriority, trafficPercent: nextTraffic, active: nextActive, reason: body.reason.trim() }),
        ],
      );
      return { id: ruleId, priority: nextPriority, trafficPercent: nextTraffic, active: nextActive };
    });
  }

  async toggleCircuitBreaker(providerId: string, staffUserId: string, active: boolean, reason: string) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    return withTransaction(this.pool, async (client) => {
      const cur = await client.query(`SELECT id, code, active FROM sika.providers WHERE id = $1 FOR UPDATE`, [providerId]);
      if (cur.rowCount === 0) throw new NotFoundException('Provider not found');
      await client.query(`UPDATE sika.providers SET active = $1 WHERE id = $2`, [active, providerId]);
      if (!active) {
        await client.query(
          `INSERT INTO sika.provider_incidents (provider_id, title, severity)
           VALUES ($1, $2, 'major')`,
          [providerId, `Circuit breaker opened: ${reason.trim()}`],
        );
      } else {
        await client.query(
          `UPDATE sika.provider_incidents SET resolved_at = now()
           WHERE provider_id = $1 AND resolved_at IS NULL`,
          [providerId],
        );
      }
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, 'control.provider_breaker_toggled', 'provider', $2, $3::jsonb, $4::jsonb)`,
        [staffUserId, providerId, JSON.stringify({ active: cur.rows[0]!.active }), JSON.stringify({ active, reason: reason.trim() })],
      );
      return { id: providerId, active };
    });
  }

  // ---- Step 8: Developer Platform Traffic & Webhook Health ----
  async getDeveloperTraffic() {
    const [requestLogs, webhookDeliveries, apps] = await Promise.all([
      this.pool.query(
        `SELECT id, organization_id, method, path, status_code, duration_ms, request_id, created_at
         FROM sika.api_request_logs ORDER BY created_at DESC LIMIT 50`,
      ),
      this.pool.query(
        `SELECT wd.id, wd.status, wd.attempt_count, wd.last_http_status, wd.created_at, we.url
         FROM sika.webhook_deliveries wd
         JOIN sika.webhook_endpoints we ON we.id = wd.endpoint_id
         ORDER BY wd.created_at DESC LIMIT 50`,
      ),
      this.pool.query(
        `SELECT da.id, da.name, da.webhook_url, da.created_at, o.display_name AS org_name
         FROM sika.developer_apps da JOIN sika.organizations o ON o.id = da.organization_id
         ORDER BY da.created_at DESC LIMIT 50`,
      ),
    ]);
    return { requestLogs: requestLogs.rows, webhookDeliveries: webhookDeliveries.rows, apps: apps.rows };
  }

  // ---- Step 8: System Health & Background Jobs ----
  async getSystemHealth() {
    let dbUp = false;
    let redisUp = false;
    try {
      await this.pool.query('SELECT 1');
      dbUp = true;
    } catch {
      dbUp = false;
    }
    try {
      redisUp = (await this.redis.ping()) === 'PONG';
    } catch {
      redisUp = false;
    }

    const [webhooks, settlements, pools, settings] = await Promise.all([
      this.pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
           COUNT(*) FILTER (WHERE status = 'gave_up')::int AS gave_up
         FROM sika.webhook_deliveries`,
      ),
      this.pool.query(`SELECT MAX(created_at) AS last_run FROM sika.settlement_batches`),
      this.pool.query(`SELECT MAX(taken_at) AS last_run FROM sika.pool_balance_snapshots`),
      this.pool.query(`SELECT key, value_json FROM sika.platform_settings ORDER BY key ASC`),
    ]);

    return {
      services: { api: 'up', postgres: dbUp ? 'up' : 'down', redis: redisUp ? 'up' : 'down' },
      queues: webhooks.rows[0] ?? { pending: 0, gave_up: 0 },
      scheduledJobs: {
        lastSettlementRun: settlements.rows[0]?.last_run ?? null,
        lastPoolCheck: pools.rows[0]?.last_run ?? null,
      },
      settings: settings.rows,
    };
  }

  // ---- Step 9: Communications ----
  async getCommunications() {
    const [templates, announcements, notifications] = await Promise.all([
      this.pool.query(`SELECT * FROM sika.communication_templates ORDER BY key ASC, version DESC LIMIT 50`),
      this.pool.query(`SELECT * FROM sika.announcements ORDER BY created_at DESC LIMIT 30`),
      this.pool.query(`SELECT id, channel, status, created_at FROM sika.notifications ORDER BY created_at DESC LIMIT 50`),
    ]);
    return { templates: templates.rows, announcements: announcements.rows, notifications: notifications.rows };
  }

  async saveTemplate(
    staffUserId: string,
    body: { key: string; channel: 'sms' | 'email'; locale?: string; subject?: string; body: string },
  ) {
    if (!body.key?.trim() || !body.body?.trim()) throw new BadRequestException('key and body are required');
    const locale = body.locale ?? 'en';
    const verRes = await this.pool.query<{ max_ver: number }>(
      `SELECT COALESCE(MAX(version), 0)::int AS max_ver FROM sika.communication_templates WHERE key = $1 AND channel = $2 AND locale = $3`,
      [body.key.trim(), body.channel, locale],
    );
    const nextVersion = (verRes.rows[0]?.max_ver ?? 0) + 1;
    const res = await this.pool.query(
      `INSERT INTO sika.communication_templates (key, channel, locale, subject, body, version, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [body.key.trim(), body.channel, locale, body.subject ?? null, body.body.trim(), nextVersion, staffUserId],
    );
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, 'control.template_saved', 'communication_template', $2, $3::jsonb)`,
      [staffUserId, res.rows[0]!.id, JSON.stringify({ key: body.key, version: nextVersion })],
    );
    return res.rows[0];
  }

  async createAnnouncement(
    staffUserId: string,
    body: { title: string; body: string; audience?: 'all' | 'merchants' | 'developers' | 'wallets' },
  ) {
    if (!body.title?.trim() || !body.body?.trim()) throw new BadRequestException('title and body are required');
    const res = await this.pool.query(
      `INSERT INTO sika.announcements (title, body, audience, created_by) VALUES ($1, $2, $3, $4) RETURNING *`,
      [body.title.trim(), body.body.trim(), body.audience ?? 'all', staffUserId],
    );
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, 'control.announcement_created', 'announcement', $2, $3::jsonb)`,
      [staffUserId, res.rows[0]!.id, JSON.stringify({ title: body.title.trim(), audience: body.audience ?? 'all' })],
    );
    return res.rows[0];
  }

  // ---- Step 9: Reports & Pricing ----
  async getReportsSummary() {
    const [daily, byMerchant] = await Promise.all([
      this.pool.query(
        `SELECT date_trunc('day', created_at)::date::text AS day,
                COUNT(*)::int AS total_count,
                COALESCE(SUM(amount_minor) FILTER (WHERE status = 'succeeded'), 0)::text AS succeeded_minor,
                COALESCE(SUM(fee_minor) FILTER (WHERE status = 'succeeded'), 0)::text AS fee_minor
         FROM sika.payments
         WHERE livemode = false
         GROUP BY 1 ORDER BY 1 DESC LIMIT 30`,
      ),
      this.pool.query(
        `SELECT o.display_name, COUNT(p.id)::int AS payment_count,
                COALESCE(SUM(p.amount_minor) FILTER (WHERE p.status = 'succeeded'), 0)::text AS volume_minor
         FROM sika.organizations o
         LEFT JOIN sika.payments p ON p.organization_id = o.id
         GROUP BY o.id, o.display_name ORDER BY volume_minor DESC LIMIT 20`,
      ),
    ]);
    return { daily: daily.rows, byMerchant: byMerchant.rows };
  }

  async getPricing() {
    const [plans, rules, overrides] = await Promise.all([
      this.pool.query(`SELECT * FROM sika.pricing_plans ORDER BY name ASC`),
      this.pool.query(`SELECT * FROM sika.pricing_rules ORDER BY rail ASC`),
      this.pool.query(
        `SELECT op.*, o.display_name FROM sika.organization_pricing op
         JOIN sika.organizations o ON o.id = op.organization_id LIMIT 50`,
      ),
    ]);
    return { plans: plans.rows, rules: rules.rows, overrides: overrides.rows };
  }

  async updatePricingRule(
    ruleId: string,
    staffUserId: string,
    body: { percentBps?: number; fixedMinor?: number; minMinor?: number; capMinor?: number | null; reason: string },
  ) {
    if (!body.reason?.trim()) throw new BadRequestException('reason is required');
    return withTransaction(this.pool, async (client) => {
      const cur = await client.query(`SELECT * FROM sika.pricing_rules WHERE id = $1 FOR UPDATE`, [ruleId]);
      if (cur.rowCount === 0) throw new NotFoundException('Pricing rule not found');
      const r = cur.rows[0]!;
      const nextBps = body.percentBps ?? r.percent_bps;
      const nextFixed = body.fixedMinor ?? r.fixed_minor;
      const nextMin = body.minMinor ?? r.min_minor;
      const nextCap = body.capMinor !== undefined ? body.capMinor : r.cap_minor;
      await client.query(
        `UPDATE sika.pricing_rules SET percent_bps = $1, fixed_minor = $2, min_minor = $3, cap_minor = $4 WHERE id = $5`,
        [nextBps, nextFixed, nextMin, nextCap, ruleId],
      );
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, 'control.pricing_rule_updated', 'pricing_rule', $2, $3::jsonb, $4::jsonb)`,
        [
          staffUserId,
          ruleId,
          JSON.stringify({ percentBps: r.percent_bps, fixedMinor: r.fixed_minor }),
          JSON.stringify({ percentBps: nextBps, fixedMinor: nextFixed, reason: body.reason.trim() }),
        ],
      );
      return { id: ruleId, percentBps: nextBps, fixedMinor: nextFixed };
    });
  }

  // ---- Step 9: Settings, Staff & Roles, Two-Person Feature Flags, Audit Log ----
  async getSettings(actorRole: string, actorId: string) {
    const [staff, settings, flagRequests, auditLogs] = await Promise.all([
      this.pool.query(
        `SELECT id, full_name, email, platform_role, status, created_at
         FROM sika.users WHERE platform_role <> 'none' ORDER BY created_at ASC`,
      ),
      this.pool.query(`SELECT * FROM sika.platform_settings ORDER BY key ASC`),
      this.pool.query(
        `SELECT ffr.*, u.full_name AS requester_name
         FROM sika.feature_flag_requests ffr JOIN sika.users u ON u.id = ffr.requested_by
         ORDER BY ffr.created_at DESC LIMIT 30`,
      ),
      actorRole === 'support'
        ? this.pool.query(
            `SELECT id, actor_id, action, entity_type, entity_id, after, created_at
             FROM sika.audit_logs WHERE actor_id = $1 ORDER BY created_at DESC LIMIT 50`,
            [actorId],
          )
        : this.pool.query(
            `SELECT id, actor_id, action, entity_type, entity_id, after, created_at
             FROM sika.audit_logs ORDER BY created_at DESC LIMIT 100`,
          ),
    ]);
    return { staff: staff.rows, settings: settings.rows, flagRequests: flagRequests.rows, auditLogs: auditLogs.rows };
  }

  async updateStaffRole(
    targetUserId: string,
    staffUserId: string,
    role: 'none' | 'support' | 'risk_analyst' | 'finance' | 'ops_admin' | 'super_admin',
    reason: string,
  ) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    return withTransaction(this.pool, async (client) => {
      const cur = await client.query(`SELECT id, platform_role FROM sika.users WHERE id = $1 FOR UPDATE`, [targetUserId]);
      if (cur.rowCount === 0) throw new NotFoundException('User not found');
      await client.query(`UPDATE sika.users SET platform_role = $1::sika.platform_role WHERE id = $2`, [role, targetUserId]);
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, 'control.staff_role_updated', 'user', $2, $3::jsonb, $4::jsonb)`,
        [staffUserId, targetUserId, JSON.stringify({ role: cur.rows[0]!.platform_role }), JSON.stringify({ role, reason: reason.trim() })],
      );
      return { userId: targetUserId, platformRole: role };
    });
  }

  async updatePlatformSetting(key: string, staffUserId: string, valueJson: Record<string, unknown>, reason: string) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    if (key === 'CONSUMER_WALLET_LIVE_ENABLED') {
      throw new BadRequestException('Money-related feature flags require two-person approval via feature-flags endpoint');
    }
    const res = await this.pool.query(
      `INSERT INTO sika.platform_settings (key, value_json, updated_by, updated_at)
       VALUES ($1, $2::jsonb, $3, now())
       ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_by = EXCLUDED.updated_by, updated_at = now()
       RETURNING *`,
      [key, JSON.stringify(valueJson), staffUserId],
    );
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, after)
       VALUES ('user', $1, 'control.setting_updated', 'platform_setting', $2::jsonb)`,
      [staffUserId, JSON.stringify({ key, valueJson, reason: reason.trim() })],
    );
    return res.rows[0];
  }

  async requestFeatureFlag(staffUserId: string, flagKey: string, targetValue: boolean, reason: string) {
    if (!flagKey?.trim() || !reason?.trim()) throw new BadRequestException('flagKey and reason are required');
    const res = await this.pool.query(
      `INSERT INTO sika.feature_flag_requests (flag_key, target_value, reason, requested_by)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [flagKey.trim(), targetValue, reason.trim(), staffUserId],
    );
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, 'control.feature_flag_requested', 'feature_flag_request', $2, $3::jsonb)`,
      [staffUserId, res.rows[0]!.id, JSON.stringify({ flagKey, targetValue, reason: reason.trim() })],
    );
    return res.rows[0];
  }

  async decideFeatureFlag(
    reqId: string,
    staffUserId: string,
    decision: 'approved' | 'rejected',
    reason: string,
  ) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    return withTransaction(this.pool, async (client) => {
      const cur = await client.query(`SELECT * FROM sika.feature_flag_requests WHERE id = $1 FOR UPDATE`, [reqId]);
      if (cur.rowCount === 0) throw new NotFoundException('Feature flag request not found');
      const r = cur.rows[0]!;
      if (r.status !== 'pending') throw new ConflictException('Request already decided');
      if (r.requested_by === staffUserId) {
        throw new ConflictException('Feature flag approval requires a second super_admin');
      }

      await client.query(
        `UPDATE sika.feature_flag_requests
         SET status = $1, approved_by = $2, decision_reason = $3, decided_at = now()
         WHERE id = $4`,
        [decision, staffUserId, reason.trim(), reqId],
      );

      if (decision === 'approved') {
        await client.query(
          `INSERT INTO sika.platform_settings (key, value_json, updated_by, updated_at)
           VALUES ($1, $2::jsonb, $3, now())
           ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [r.flag_key, JSON.stringify({ enabled: r.target_value }), staffUserId],
        );
      }

      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
         VALUES ('user', $1, $2, 'feature_flag_request', $3, $4::jsonb)`,
        [staffUserId, `control.feature_flag_${decision}`, reqId, JSON.stringify({ flagKey: r.flag_key, targetValue: r.target_value, reason: reason.trim() })],
      );

      return { id: reqId, status: decision, flagKey: r.flag_key, enabled: r.target_value };
    });
  }
}
