import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type pg from 'pg';
import { Redis } from 'ioredis';
import { withTransaction } from '@sika/ledger';
import { listEmailTemplates, maskEmailForSupport } from '@sika/notifications';
import { PG_POOL } from '../database/database.module.js';
import { CircuitBreakerService } from '../payments/circuit-breaker.service.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

@Injectable()
export class ControlOpsSysService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(CircuitBreakerService) private readonly breaker: CircuitBreakerService,
  ) {}

  // ---- Step 8: Providers & Routing ----
  async getProvidersAndRouting() {
    const [providers, routingRules, credentials, incidents, methodBreakers] = await Promise.all([
      this.pool.query(`SELECT id, code, name, active, created_at FROM sika.providers ORDER BY code ASC`),
      this.pool.query(
        `SELECT rr.id, rr.rail::text AS rail, rr.livemode, rr.provider_id, p.code AS provider_code, rr.priority, rr.traffic_percent, rr.active
         FROM sika.routing_rules rr JOIN sika.providers p ON p.id = rr.provider_id
         ORDER BY rr.rail ASC, rr.livemode ASC, rr.priority ASC`,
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
      this.breaker.listStatesAndEvents(),
    ]);
    return {
      providers: providers.rows,
      routingRules: routingRules.rows,
      credentials: credentials.rows,
      incidents: incidents.rows,
      methodBreakers,
    };
  }

  async resetMethodBreaker(providerId: string, rail: string, staffUserId: string, reason: string) {
    return this.breaker.manualReset(providerId, rail, staffUserId, reason);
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
    let workerHeartbeatRaw: string | null = null;
    try {
      redisUp = (await this.redis.ping()) === 'PONG';
      if (redisUp) {
        workerHeartbeatRaw = await this.redis.get('sika:worker:heartbeat');
      }
    } catch {
      redisUp = false;
    }
    const hbMs = workerHeartbeatRaw ? Number(workerHeartbeatRaw) : NaN;
    const heartbeatAgeSeconds = Number.isFinite(hbMs)
      ? Math.max(0, Math.floor((Date.now() - hbMs) / 1000))
      : null;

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
      worker: {
        status: heartbeatAgeSeconds !== null && heartbeatAgeSeconds <= 90 ? 'up' : 'stale',
        heartbeatAgeSeconds,
        lastHeartbeatAt: Number.isFinite(hbMs) ? new Date(hbMs).toISOString() : null,
      },
      queues: webhooks.rows[0] ?? { pending: 0, gave_up: 0 },
      scheduledJobs: {
        lastSettlementRun: settlements.rows[0]?.last_run ?? null,
        lastPoolCheck: pools.rows[0]?.last_run ?? null,
      },
      settings: settings.rows,
    };
  }

  // ---- Step 9: Communications ----
  async getCommunications(actorRoles: string[] = []) {
    const isSupportOnly =
      actorRoles.includes('support') &&
      !actorRoles.includes('ops_admin') &&
      !actorRoles.includes('super_admin');
    const isStagingMailboxVisible =
      (process.env.EMAIL_PROVIDER ?? 'log').trim().toLowerCase() === 'log' ||
      Boolean(process.env.EMAIL_ALLOWLIST?.trim());

    const [templates, announcements, notifications, bounces, failedRes, mailboxRes] = await Promise.all([
      this.pool.query(`SELECT * FROM sika.communication_templates ORDER BY key ASC, version DESC LIMIT 50`),
      this.pool.query(`SELECT * FROM sika.announcements ORDER BY created_at DESC LIMIT 30`),
      this.pool.query(
        `SELECT id, channel, destination, template, subject, status, attempts, error, mailbox_only, created_at, sent_at
         FROM sika.notifications
         ORDER BY created_at DESC LIMIT 100`,
      ),
      this.pool.query(`SELECT id, email, reason, provider, bounced_at FROM sika.email_bounces ORDER BY bounced_at DESC LIMIT 50`),
      this.pool.query<{ cnt: number }>(`SELECT COUNT(*)::int AS cnt FROM sika.notifications WHERE status = 'failed'`),
      isStagingMailboxVisible
        ? this.pool.query(
            `SELECT id, destination, template, subject, html_body, text_body, status, mailbox_only, created_at, sent_at
             FROM sika.notifications
             WHERE channel = 'email'
             ORDER BY created_at DESC LIMIT 50`,
          )
        : Promise.resolve({ rows: [] }),
    ]);

    const maskedNotifications = notifications.rows.map((row) => ({
      ...row,
      destination:
        isSupportOnly && row.channel === 'email' && typeof row.destination === 'string'
          ? maskEmailForSupport(row.destination)
          : row.destination,
    }));

    return {
      templates: templates.rows,
      announcements: announcements.rows,
      notifications: maskedNotifications,
      bounces: bounces.rows,
      failedCount: failedRes.rows[0]?.cnt ?? 0,
      testMailbox: isStagingMailboxVisible ? mailboxRes.rows : [],
      testMailboxEnabled: isStagingMailboxVisible,
      templatePreviews: listEmailTemplates().map((t) => ({
        key: t.key,
        isSecurity: t.isSecurity,
        subject: t.sample.subject,
        html: t.sample.html,
        text: t.sample.text,
      })),
    };
  }

  async resendNotification(notificationId: string, staffUserId: string, reason: string, ip?: string) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    return withTransaction(this.pool, async (client) => {
      const existing = await client.query<{ id: string; status: string; template: string }>(
        `SELECT id, status::text AS status, template FROM sika.notifications WHERE id = $1 FOR UPDATE`,
        [notificationId],
      );
      if (existing.rowCount === 0) throw new NotFoundException('Notification not found');

      await client.query(
        `UPDATE sika.notifications
         SET status = 'queued'::sika.notify_status,
             attempts = 0,
             next_attempt_at = now(),
             error = NULL
         WHERE id = $1`,
        [notificationId],
      );

      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
         VALUES ('user', $1, 'control.notification_resent', 'notification', $2, $3::jsonb, $4::jsonb, $5::inet)`,
        [
          staffUserId,
          notificationId,
          JSON.stringify({ status: existing.rows[0]!.status }),
          JSON.stringify({ status: 'queued', reason: reason.trim() }),
          ip ?? null,
        ],
      );

      return { id: notificationId, status: 'queued' };
    });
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
    const [plans, rules, overrides, changeRequests] = await Promise.all([
      this.pool.query(`SELECT * FROM sika.pricing_plans ORDER BY name ASC`),
      this.pool.query(`SELECT * FROM sika.pricing_rules ORDER BY rail ASC`),
      this.pool.query(
        `SELECT op.*, o.display_name FROM sika.organization_pricing op
         JOIN sika.organizations o ON o.id = op.organization_id LIMIT 50`,
      ),
      this.pool.query(
        `SELECT pcr.*, u.full_name AS requester_name
         FROM sika.pricing_change_requests pcr
         JOIN sika.users u ON u.id = pcr.requested_by
         ORDER BY pcr.created_at DESC LIMIT 30`,
      ),
    ]);
    return { plans: plans.rows, rules: rules.rows, overrides: overrides.rows, changeRequests: changeRequests.rows };
  }

  async requestPricingChange(
    ruleId: string,
    staffUserId: string,
    body: { percentBps?: number; fixedMinor?: number; minMinor?: number; capMinor?: number | null; reason: string },
  ) {
    if (!body.reason?.trim()) throw new BadRequestException('reason is required');
    const cur = await this.pool.query(`SELECT * FROM sika.pricing_rules WHERE id = $1`, [ruleId]);
    if (cur.rowCount === 0) throw new NotFoundException('Pricing rule not found');
    const r = cur.rows[0]!;
    const nextBps = body.percentBps ?? r.percent_bps;
    const nextFixed = body.fixedMinor ?? r.fixed_minor;
    const nextMin = body.minMinor ?? r.min_minor;
    const nextCap = body.capMinor !== undefined ? body.capMinor : r.cap_minor;

    const res = await this.pool.query(
      `INSERT INTO sika.pricing_change_requests
         (pricing_rule_id, percent_bps, fixed_minor, min_minor, cap_minor, reason, requested_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [ruleId, nextBps, nextFixed, nextMin, nextCap, body.reason.trim(), staffUserId],
    );
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, 'control.pricing_change_requested', 'pricing_change_request', $2, $3::jsonb)`,
      [staffUserId, res.rows[0]!.id, JSON.stringify({ ruleId, percentBps: nextBps, fixedMinor: nextFixed, reason: body.reason.trim() })],
    );
    return res.rows[0];
  }

  async decidePricingChange(
    reqId: string,
    staffUserId: string,
    decision: 'approved' | 'rejected',
    reason: string,
  ) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    return withTransaction(this.pool, async (client) => {
      const reqRes = await client.query(`SELECT * FROM sika.pricing_change_requests WHERE id = $1 FOR UPDATE`, [reqId]);
      if (reqRes.rowCount === 0) throw new NotFoundException('Pricing change request not found');
      const pr = reqRes.rows[0]!;
      if (pr.status !== 'pending') throw new ConflictException('Pricing change request already decided');
      if (pr.requested_by === staffUserId) {
        throw new ConflictException('Pricing changes require a second person approval');
      }

      const ruleRes = await client.query(`SELECT * FROM sika.pricing_rules WHERE id = $1 FOR UPDATE`, [pr.pricing_rule_id]);
      const beforeRule = ruleRes.rows[0]!;

      await client.query(
        `UPDATE sika.pricing_change_requests
         SET status = $1, approved_by = $2, decision_reason = $3, decided_at = now()
         WHERE id = $4`,
        [decision, staffUserId, reason.trim(), reqId],
      );

      if (decision === 'approved') {
        await client.query(
          `UPDATE sika.pricing_rules
           SET percent_bps = $1, fixed_minor = $2, min_minor = $3, cap_minor = $4
           WHERE id = $5`,
          [pr.percent_bps, pr.fixed_minor, pr.min_minor, pr.cap_minor, pr.pricing_rule_id],
        );
      }

      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, $2, 'pricing_rule', $3, $4::jsonb, $5::jsonb)`,
        [
          staffUserId,
          `control.pricing_change_${decision}`,
          pr.pricing_rule_id,
          JSON.stringify({ percentBps: beforeRule.percent_bps, fixedMinor: beforeRule.fixed_minor, minMinor: beforeRule.min_minor, capMinor: beforeRule.cap_minor }),
          JSON.stringify({ percentBps: pr.percent_bps, fixedMinor: pr.fixed_minor, minMinor: pr.min_minor, capMinor: pr.cap_minor, reason: reason.trim() }),
        ],
      );

      return { id: reqId, status: decision, pricingRuleId: pr.pricing_rule_id };
    });
  }

  async updatePricingRule() {
    throw new BadRequestException('Pricing changes require two-person approval via /v1/control/pricing/rules/:ruleId/request');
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
    if (targetUserId === staffUserId) {
      throw new ConflictException('Nobody can change their own platform_role');
    }
    return withTransaction(this.pool, async (client) => {
      const actorRes = await client.query(`SELECT platform_role FROM sika.users WHERE id = $1`, [staffUserId]);
      if (actorRes.rows[0]?.platform_role !== 'super_admin') {
        throw new ForbiddenException('Only super_admin can change staff roles or grant super_admin');
      }

      const cur = await client.query(`SELECT id, platform_role, status FROM sika.users WHERE id = $1 FOR UPDATE`, [targetUserId]);
      if (cur.rowCount === 0) throw new NotFoundException('User not found');

      if (cur.rows[0]!.platform_role === 'super_admin' && role !== 'super_admin') {
        const remaining = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM sika.users WHERE platform_role = 'super_admin' AND status = 'active' AND id <> $1`,
          [targetUserId],
        );
        if ((remaining.rows[0]?.cnt ?? 0) === 0) {
          throw new ConflictException('Cannot demote the last active super_admin');
        }
      }

      await client.query(`UPDATE sika.users SET platform_role = $1::sika.platform_role WHERE id = $2`, [role, targetUserId]);
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, 'control.staff_role_updated', 'user', $2, $3::jsonb, $4::jsonb)`,
        [staffUserId, targetUserId, JSON.stringify({ role: cur.rows[0]!.platform_role }), JSON.stringify({ role, reason: reason.trim() })],
      );
      return { userId: targetUserId, platformRole: role };
    });
  }

  async deactivateStaff(targetUserId: string, staffUserId: string, reason: string) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    if (targetUserId === staffUserId) {
      throw new ConflictException('You cannot deactivate yourself');
    }
    return withTransaction(this.pool, async (client) => {
      const actorRes = await client.query(`SELECT platform_role FROM sika.users WHERE id = $1`, [staffUserId]);
      if (actorRes.rows[0]?.platform_role !== 'super_admin') {
        throw new ForbiddenException('Only super_admin can deactivate staff');
      }

      const cur = await client.query(`SELECT id, platform_role, status FROM sika.users WHERE id = $1 FOR UPDATE`, [targetUserId]);
      if (cur.rowCount === 0) throw new NotFoundException('User not found');

      if (cur.rows[0]!.platform_role === 'super_admin') {
        const remaining = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM sika.users WHERE platform_role = 'super_admin' AND status = 'active' AND id <> $1`,
          [targetUserId],
        );
        if ((remaining.rows[0]?.cnt ?? 0) === 0) {
          throw new ConflictException('Cannot deactivate the last active super_admin');
        }
      }

      await client.query(`UPDATE sika.users SET status = 'suspended' WHERE id = $1`, [targetUserId]);
      await client.query(`UPDATE sika.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [targetUserId]);
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, 'control.staff_deactivated', 'user', $2, $3::jsonb, $4::jsonb)`,
        [staffUserId, targetUserId, JSON.stringify({ status: cur.rows[0]!.status }), JSON.stringify({ status: 'suspended', reason: reason.trim() })],
      );
      return { userId: targetUserId, status: 'suspended' };
    });
  }

  async updatePlatformSetting(key: string, staffUserId: string, valueJson: Record<string, unknown>, reason: string) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    const existing = await this.pool.query<{ money_related: boolean }>(
      `SELECT money_related FROM sika.platform_settings WHERE key = $1`,
      [key],
    );
    if (existing.rows[0]?.money_related) {
      throw new BadRequestException('Money-related feature flags require two-person super_admin approval via feature-flags endpoint');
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
