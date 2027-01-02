import { randomInt } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type pg from 'pg';
import type { Redis } from 'ioredis';
import { withTransaction } from '@sika/ledger';
import { hashForLookup, normalizeGhanaPhone } from '@sika/shared';
import { loadConfig } from '../config.js';
import { PG_POOL } from '../database/database.module.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

function maskPhone(phone: string | null): string | null {
  if (!phone) return null;
  if (phone.length < 6) return '***';
  return `${phone.slice(0, 4)}****${phone.slice(-3)}`;
}

function maskEmail(email: string | null): string | null {
  if (!email) return null;
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  return `${local.slice(0, 2)}***@${domain}`;
}

@Injectable()
export class ControlStep11Service {
  private readonly config = loadConfig();

  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  hashPhone(phoneE164: string, keyOverride?: string): string {
    return hashForLookup(phoneE164, keyOverride ?? this.config.phoneHashKey);
  }

  // =========================================================================
  // A. CUSTOMER 360 — PHONE-FIRST
  // =========================================================================

  async getCustomer360(
    phoneInput: string,
    staffUserId: string,
    platformRole: string,
    platformRoles: string[],
    reason: 'incoming_call' | 'ticket' | 'investigation' = 'incoming_call',
  ) {
    const allowedReasons = new Set(['incoming_call', 'ticket', 'investigation']);
    if (!allowedReasons.has(reason)) {
      throw new BadRequestException('reason must be incoming_call, ticket, or investigation');
    }

    let phoneE164: string;
    try {
      phoneE164 = normalizeGhanaPhone(phoneInput);
    } catch {
      throw new BadRequestException('Please enter a valid Ghana phone number');
    }

    // Rate limit per staff user: 60 lookups/hour
    const rlKey = `sika:c360:rl:${staffUserId}`;
    const count = await this.redis.incr(rlKey);
    if (count === 1) await this.redis.expire(rlKey, 3600);
    if (count > 60) {
      throw new HttpException('Customer 360 lookup rate limit exceeded (60/hour)', HttpStatus.TOO_MANY_REQUESTS);
    }

    const phoneHash = this.hashPhone(phoneE164);

    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, after)
       VALUES ('user', $1, 'control.customer360_lookup', 'customer_phone', $2::jsonb)`,
      [staffUserId, JSON.stringify({ phoneHash, reason, hourlyCount: count })],
    );
    if (count >= 40) {
      await this.pool.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, after)
         VALUES ('system', $1, 'control.customer360_unusual_volume', 'staff_user', $2::jsonb)`,
        [staffUserId, JSON.stringify({ hourlyCount: count, threshold: 40 })],
      );
    }

    const maskPii = platformRole === 'support';
    const roles = new Set(platformRoles.length > 0 ? platformRoles : [platformRole]);
    const hasAny = (...allowed: string[]) => allowed.some((r) => roles.has(r));

    const [
      paymentsRes,
      refundsRes,
      ticketsRes,
      callsRes,
      notesRes,
      blocklistRes,
      walletRes,
      userRes,
    ] = await Promise.all([
      this.pool.query(
        `SELECT p.id, p.reference, p.organization_id, o.display_name AS merchant_name,
                p.amount_minor, p.fee_minor, p.net_minor, p.currency, p.rail, p.status,
                p.failure_code, p.failure_message, p.payer_name_resolved, p.livemode,
                p.risk_score, p.risk_decision, p.created_at
         FROM sika.payments p
         JOIN sika.organizations o ON o.id = p.organization_id
         WHERE p.payer_phone_e164 = $1
         ORDER BY p.created_at DESC
         LIMIT 50`,
        [phoneE164],
      ),
      this.pool.query(
        `SELECT r.id, r.reference, r.payment_id, p.reference AS payment_reference,
                r.amount_minor, r.currency, r.status, r.reason, r.created_at
         FROM sika.refunds r
         JOIN sika.payments p ON p.id = r.payment_id
         WHERE p.payer_phone_e164 = $1
         ORDER BY r.created_at DESC
         LIMIT 30`,
        [phoneE164],
      ),
      this.pool.query(
        `SELECT t.id, t.ticket_number, t.category, t.subject, t.status, t.priority,
                t.sla_due_at, t.created_at, o.display_name AS merchant_name
         FROM sika.support_tickets t
         LEFT JOIN sika.organizations o ON o.id = t.organization_id
         WHERE t.customer_phone_e164 = $1
         ORDER BY t.created_at DESC
         LIMIT 30`,
        [phoneE164],
      ),
      this.pool.query(
        `SELECT c.id, c.outcome, c.summary, c.created_at, u.full_name AS staff_name
         FROM sika.customer_call_logs c
         JOIN sika.users u ON u.id = c.staff_user_id
         WHERE c.customer_phone_e164 = $1
         ORDER BY c.created_at DESC
         LIMIT 30`,
        [phoneE164],
      ),
      this.pool.query(
        `SELECT n.id, n.note, n.created_at, u.full_name AS staff_name
         FROM sika.customer_risk_notes n
         JOIN sika.users u ON u.id = n.staff_user_id
         WHERE n.customer_phone_e164 = $1
         ORDER BY n.created_at DESC
         LIMIT 30`,
        [phoneE164],
      ),
      this.pool.query(
        `SELECT id, kind, value_hash, reason, created_at
         FROM sika.blocklist_entries
         WHERE kind = 'phone' AND value_hash = $1 AND (expires_at IS NULL OR expires_at > now())
         ORDER BY created_at DESC`,
        [phoneHash],
      ),
      this.pool.query(
        `SELECT w.id, w.kyc_tier, w.status, w.created_at, u.full_name, u.email
         FROM sika.wallets w
         JOIN sika.users u ON u.id = w.user_id
         WHERE u.phone_e164 = $1
         LIMIT 1`,
        [phoneE164],
      ),
      this.pool.query(
        `SELECT id, full_name, email, status, created_at
         FROM sika.users
         WHERE phone_e164 = $1
         LIMIT 1`,
        [phoneE164],
      ),
    ]);

    const wallet = walletRes.rows[0] ?? null;
    const user = userRes.rows[0] ?? null;
    const resolvedName =
      (paymentsRes.rows.find((p) => p.payer_name_resolved)?.payer_name_resolved as string | undefined) ??
      (user?.full_name as string | undefined) ??
      'Unknown customer';

    return {
      customer: {
        phoneE164: maskPii ? maskPhone(phoneE164) : phoneE164,
        rawPhoneForActions: phoneE164,
        maskedPhone: maskPhone(phoneE164),
        displayName: resolvedName,
        email: user?.email ? (maskPii ? maskEmail(user.email as string) : user.email) : null,
        blocklisted: blocklistRes.rows.length > 0,
        blocklistHits: blocklistRes.rows,
        wallet: wallet
          ? {
              id: wallet.id,
              kycTier: wallet.kyc_tier,
              status: wallet.status,
            }
          : null,
      },
      payments: paymentsRes.rows,
      refunds: refundsRes.rows,
      tickets: ticketsRes.rows,
      calls: callsRes.rows,
      riskNotes: notesRes.rows,
      allowedActions: {
        resendReceipt: hasAny('support', 'ops_admin', 'super_admin'),
        requeryPayment: hasAny('ops_admin', 'super_admin'),
        openTicket: hasAny('support', 'ops_admin', 'super_admin'),
        logCall: hasAny('support', 'ops_admin', 'super_admin'),
        requestRefund: hasAny('finance', 'ops_admin', 'super_admin'),
        addRiskNote: hasAny('risk_analyst', 'ops_admin', 'super_admin'),
        addToWatchlist: hasAny('risk_analyst', 'ops_admin', 'super_admin'),
      },
    };
  }

  async logCustomerCall(
    staffUserId: string,
    body: { phone: string; outcome: string; summary: string; paymentId?: string },
  ) {
    const phoneE164 = normalizeGhanaPhone(body.phone);
    if (!body.summary?.trim()) throw new BadRequestException('Call summary is required');
    const res = await this.pool.query(
      `INSERT INTO sika.customer_call_logs (customer_phone_e164, payment_id, staff_user_id, outcome, summary)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [phoneE164, body.paymentId ?? null, staffUserId, body.outcome?.trim() || 'resolved', body.summary.trim()],
    );
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, 'control.customer360_call_logged', 'customer_call', $2, $3::jsonb)`,
      [staffUserId, res.rows[0]!.id, JSON.stringify({ phone: phoneE164, outcome: body.outcome, summary: body.summary.trim() })],
    );
    return res.rows[0];
  }

  async addCustomerRiskNote(staffUserId: string, body: { phone: string; note: string }) {
    const phoneE164 = normalizeGhanaPhone(body.phone);
    if (!body.note?.trim()) throw new BadRequestException('Risk note is required');
    const res = await this.pool.query(
      `INSERT INTO sika.customer_risk_notes (customer_phone_e164, staff_user_id, note)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [phoneE164, staffUserId, body.note.trim()],
    );
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, 'control.customer360_risk_note', 'customer_risk_note', $2, $3::jsonb)`,
      [staffUserId, res.rows[0]!.id, JSON.stringify({ phone: phoneE164, note: body.note.trim() })],
    );
    return res.rows[0];
  }

  async addCustomerToWatchlist(staffUserId: string, body: { phone: string; reason: string }) {
    const phoneE164 = normalizeGhanaPhone(body.phone);
    if (!body.reason?.trim()) throw new BadRequestException('Reason is required');
    const phoneHash = this.hashPhone(phoneE164);
    const res = await this.pool.query(
      `INSERT INTO sika.blocklist_entries (kind, value_hash, reason, added_by, hash_algo)
       VALUES ('phone', $1, $2, $3, 'hmac_sha256')
       ON CONFLICT (kind, value_hash) DO UPDATE SET reason = EXCLUDED.reason, hash_algo = 'hmac_sha256'
       RETURNING *`,
      [phoneHash, body.reason.trim(), staffUserId],
    );
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, 'control.customer360_watchlist_added', 'blocklist_entry', $2, $3::jsonb)`,
      [staffUserId, res.rows[0]?.id ?? null, JSON.stringify({ phoneHash, reason: body.reason.trim() })],
    );
    return res.rows[0] ?? { kind: 'phone', value_hash: phoneHash };
  }

  async openCustomerTicket(
    staffUserId: string,
    body: { phone: string; subject: string; description: string; category?: string; paymentId?: string },
  ) {
    const phoneE164 = normalizeGhanaPhone(body.phone);
    if (!body.subject?.trim() || !body.description?.trim()) {
      throw new BadRequestException('Subject and description are required');
    }
    const ticketNumber = `TKT-${Date.now().toString(36).toUpperCase()}-${randomInt(100, 999)}`;
    const res = await this.pool.query(
      `INSERT INTO sika.support_tickets
         (ticket_number, customer_phone_e164, payment_id, category, subject, description, assigned_to_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        ticketNumber,
        phoneE164,
        body.paymentId ?? null,
        body.category ?? 'complaint',
        body.subject.trim(),
        body.description.trim(),
        staffUserId,
      ],
    );
    await this.pool.query(
      `INSERT INTO sika.support_ticket_messages (ticket_id, sender_type, sender_user_id, body)
       VALUES ($1, 'staff', $2, $3)`,
      [res.rows[0]!.id, staffUserId, body.description.trim()],
    );
    return res.rows[0];
  }

  async resendCustomerReceipt(staffUserId: string, body: { paymentId: string; email?: string }) {
    const payRes = await this.pool.query(
      `SELECT id, reference, amount_minor, currency, payer_phone_e164, status
       FROM sika.payments WHERE id = $1`,
      [body.paymentId],
    );
    if (payRes.rowCount === 0) throw new NotFoundException('Payment not found');
    const p = payRes.rows[0]!;
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, 'control.customer360_receipt_resent', 'payment', $2, $3::jsonb)`,
      [staffUserId, p.id, JSON.stringify({ reference: p.reference, email: body.email ?? null })],
    );
    return { queued: true, reference: p.reference };
  }

  // =========================================================================
  // C. REGULATORY REPORTING PACK (BoG / FIC)
  // =========================================================================

  async listRegulatoryTemplates() {
    const res = await this.pool.query(
      `SELECT * FROM sika.regulatory_report_templates ORDER BY regulator ASC, name ASC`,
    );
    return res.rows;
  }

  async updateRegulatoryTemplate(
    id: string,
    staffUserId: string,
    body: { fieldsConfig?: unknown[]; layoutConfig?: Record<string, unknown>; dueDayOfMonth?: number; active?: boolean },
  ) {
    const res = await this.pool.query(
      `UPDATE sika.regulatory_report_templates
       SET fields_config = COALESCE($1::jsonb, fields_config),
           layout_config = COALESCE($2::jsonb, layout_config),
           due_day_of_month = COALESCE($3, due_day_of_month),
           active = COALESCE($4, active),
           updated_at = now()
       WHERE id = $5
       RETURNING *`,
      [
        body.fieldsConfig ? JSON.stringify(body.fieldsConfig) : null,
        body.layoutConfig ? JSON.stringify(body.layoutConfig) : null,
        body.dueDayOfMonth ?? null,
        body.active ?? null,
        id,
      ],
    );
    if (res.rowCount === 0) throw new NotFoundException('Template not found');
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, 'control.regulatory_template_updated', 'regulatory_template', $2, $3::jsonb)`,
      [staffUserId, id, JSON.stringify(body)],
    );
    return res.rows[0];
  }

  async listRegulatoryReports(platformRoles: string[]) {
    // STR register is strictly Compliance Officer (super_admin) only — omit completely for others (no tipping-off)
    const isComplianceOfficer = platformRoles.includes('super_admin');
    const res = await this.pool.query(
      `SELECT r.id, r.template_id, t.code AS template_code, t.name AS template_name, t.regulator,
              r.period_month, r.status, r.prepared_at, r.reviewed_at, r.approved_at,
              r.submitted_at, r.submission_reference, r.notes, r.created_at,
              r.payload
       FROM sika.regulatory_reports r
       JOIN sika.regulatory_report_templates t ON t.id = r.template_id
       ${isComplianceOfficer ? '' : "WHERE t.code != 'fic_monthly_str_register'"}
       ORDER BY r.period_month DESC, r.created_at DESC
       LIMIT 50`,
    );
    return res.rows;
  }

  async generateRegulatoryReport(
    staffUserId: string,
    platformRoles: string[],
    body: { templateId: string; periodMonth: string },
  ) {
    if (!/^\d{4}-\d{2}$/.test(body.periodMonth ?? '')) {
      throw new BadRequestException('periodMonth must be YYYY-MM');
    }
    const tRes = await this.pool.query(
      `SELECT * FROM sika.regulatory_report_templates WHERE id = $1`,
      [body.templateId],
    );
    if (tRes.rowCount === 0) throw new NotFoundException('Template not found');
    const tpl = tRes.rows[0]!;

    if (tpl.code === 'fic_monthly_str_register' && !platformRoles.includes('super_admin')) {
      throw new ForbiddenException('STR register is restricted to Compliance Officer');
    }

    const startDate = `${body.periodMonth}-01`;
    const [byChannel, byNetwork, totals, activeMerchants, fraudCases, complaints, strCases] =
      await Promise.all([
        this.pool.query(
          `SELECT channel::text AS channel, COUNT(*)::int AS count, COALESCE(SUM(amount_minor), 0)::text AS value_minor
           FROM sika.payments
           WHERE created_at >= $1::date AND created_at < ($1::date + interval '1 month')
           GROUP BY channel`,
          [startDate],
        ),
        this.pool.query(
          `SELECT rail::text AS network, COUNT(*)::int AS count,
                  COUNT(*) FILTER (WHERE status = 'succeeded')::int AS succeeded,
                  COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
                  COALESCE(SUM(amount_minor) FILTER (WHERE status = 'succeeded'), 0)::text AS succeeded_minor
           FROM sika.payments
           WHERE created_at >= $1::date AND created_at < ($1::date + interval '1 month')
           GROUP BY rail`,
          [startDate],
        ),
        this.pool.query(
          `SELECT COUNT(*)::int AS total_count,
                  COUNT(*) FILTER (WHERE status = 'succeeded')::int AS succeeded_count,
                  COUNT(*) FILTER (WHERE status IN ('failed', 'expired'))::int AS failed_count,
                  COALESCE(SUM(amount_minor) FILTER (WHERE status = 'succeeded'), 0)::text AS succeeded_minor
           FROM sika.payments
           WHERE created_at >= $1::date AND created_at < ($1::date + interval '1 month')`,
          [startDate],
        ),
        this.pool.query(
          `SELECT COUNT(*)::int AS active_merchants
           FROM sika.organizations WHERE type = 'merchant' AND status = 'live'`,
        ),
        this.pool.query(
          `SELECT COUNT(*)::int AS fraud_cases
           FROM sika.review_cases
           WHERE opened_at >= $1::date AND opened_at < ($1::date + interval '1 month')`,
          [startDate],
        ),
        this.pool.query(
          `SELECT COUNT(*)::int AS received,
                  COUNT(*) FILTER (WHERE status IN ('resolved', 'closed'))::int AS resolved,
                  COALESCE(AVG(EXTRACT(EPOCH FROM (resolved_at - created_at)) / 3600) FILTER (WHERE resolved_at IS NOT NULL), 0)::numeric(10,2)::text AS avg_resolution_hours
           FROM sika.support_tickets
           WHERE created_at >= $1::date AND created_at < ($1::date + interval '1 month')`,
          [startDate],
        ),
        tpl.code === 'fic_monthly_str_register'
          ? this.pool.query(
              `SELECT id, subject_type, subject_id, case_type, summary, status, created_at
               FROM sika.aml_cases
               WHERE created_at >= $1::date AND created_at < ($1::date + interval '1 month')
               ORDER BY created_at DESC`,
              [startDate],
            )
          : Promise.resolve({ rows: [] }),
      ]);

    const payload = {
      templateCode: tpl.code,
      regulator: tpl.regulator,
      periodMonth: body.periodMonth,
      generatedAt: new Date().toISOString(),
      fieldsConfig: tpl.fields_config,
      summary: totals.rows[0],
      activeMerchants: activeMerchants.rows[0]?.active_merchants ?? 0,
      byChannel: byChannel.rows,
      byNetwork: byNetwork.rows,
      fraudCases: fraudCases.rows[0]?.fraud_cases ?? 0,
      complaints: complaints.rows[0],
      strRegister: tpl.code === 'fic_monthly_str_register' ? strCases.rows : undefined,
    };

    const ins = await this.pool.query(
      `INSERT INTO sika.regulatory_reports (template_id, period_month, status, payload, prepared_by)
       VALUES ($1, $2, 'prepared', $3::jsonb, $4)
       RETURNING *`,
      [tpl.id, body.periodMonth, JSON.stringify(payload), staffUserId],
    );

    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, 'control.regulatory_report_generated', 'regulatory_report', $2, $3::jsonb)`,
      [staffUserId, ins.rows[0]!.id, JSON.stringify({ templateCode: tpl.code, periodMonth: body.periodMonth })],
    );
    return ins.rows[0];
  }

  async transitionRegulatoryReport(
    reportId: string,
    staffUserId: string,
    platformRoles: string[],
    body: { action: 'review' | 'approve' | 'submit'; submissionReference?: string; notes?: string },
  ) {
    const rRes = await this.pool.query(
      `SELECT r.*, t.code AS template_code
       FROM sika.regulatory_reports r
       JOIN sika.regulatory_report_templates t ON t.id = r.template_id
       WHERE r.id = $1`,
      [reportId],
    );
    if (rRes.rowCount === 0) throw new NotFoundException('Regulatory report not found');
    const report = rRes.rows[0]!;

    if (body.action === 'review') {
      if (report.status !== 'prepared') throw new BadRequestException('Only prepared reports can be reviewed');
      const upd = await this.pool.query(
        `UPDATE sika.regulatory_reports
         SET status = 'reviewed', reviewed_by = $1, reviewed_at = now(), notes = COALESCE($2, notes)
         WHERE id = $3 RETURNING *`,
        [staffUserId, body.notes ?? null, reportId],
      );
      await this.pool.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, 'control.regulatory_report_reviewed', 'regulatory_report', $2, $3::jsonb, $4::jsonb)`,
        [staffUserId, reportId, JSON.stringify({ status: report.status }), JSON.stringify({ status: 'reviewed' })],
      );
      return upd.rows[0];
    }

    if (body.action === 'approve') {
      if (!platformRoles.includes('super_admin')) {
        throw new ForbiddenException('Only Compliance Officer (super_admin) can approve regulatory reports');
      }
      if (report.status !== 'reviewed') throw new BadRequestException('Report must be reviewed before approval');
      if (report.prepared_by === staffUserId) {
        throw new ForbiddenException('Preparer cannot approve their own regulatory report');
      }
      const upd = await this.pool.query(
        `UPDATE sika.regulatory_reports
         SET status = 'approved', approved_by = $1, approved_at = now(), notes = COALESCE($2, notes)
         WHERE id = $3 RETURNING *`,
        [staffUserId, body.notes ?? null, reportId],
      );
      await this.pool.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, 'control.regulatory_report_approved', 'regulatory_report', $2, $3::jsonb, $4::jsonb)`,
        [staffUserId, reportId, JSON.stringify({ status: report.status }), JSON.stringify({ status: 'approved' })],
      );
      return upd.rows[0];
    }

    if (body.action === 'submit') {
      if (!platformRoles.includes('super_admin') && !platformRoles.includes('ops_admin')) {
        throw new ForbiddenException('Only Compliance Officer or Ops Admin can mark submitted');
      }
      if (report.status !== 'approved') throw new BadRequestException('Report must be approved before submission');
      if (!body.submissionReference?.trim()) {
        throw new BadRequestException('submissionReference is required');
      }
      const upd = await this.pool.query(
        `UPDATE sika.regulatory_reports
         SET status = 'submitted', submitted_by = $1, submitted_at = now(),
             submission_reference = $2, notes = COALESCE($3, notes)
         WHERE id = $4 RETURNING *`,
        [staffUserId, body.submissionReference.trim(), body.notes ?? null, reportId],
      );
      await this.pool.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, 'control.regulatory_report_submitted', 'regulatory_report', $2, $3::jsonb, $4::jsonb)`,
        [
          staffUserId,
          reportId,
          JSON.stringify({ status: report.status }),
          JSON.stringify({ status: 'submitted', submissionReference: body.submissionReference.trim() }),
        ],
      );
      return upd.rows[0];
    }

    throw new BadRequestException('Invalid action');
  }

  // =========================================================================
  // D. CONTROL STATUS PAGE CONFIG & INCIDENTS
  // =========================================================================

  async getStatusConfig() {
    const [thresholds, incidents] = await Promise.all([
      this.pool.query(`SELECT * FROM sika.status_thresholds ORDER BY component_code ASC`),
      this.pool.query(`SELECT * FROM sika.status_incidents ORDER BY created_at DESC LIMIT 50`),
    ]);
    return { thresholds: thresholds.rows, incidents: incidents.rows };
  }

  async updateStatusThreshold(
    componentCode: string,
    staffUserId: string,
    body: {
      degradedSuccessPct?: number;
      downSuccessPct?: number;
      degradedLatencyMs?: number;
      downLatencyMs?: number;
    },
  ) {
    const res = await this.pool.query(
      `UPDATE sika.status_thresholds
       SET degraded_success_pct = COALESCE($1, degraded_success_pct),
           down_success_pct = COALESCE($2, down_success_pct),
           degraded_latency_ms = COALESCE($3, degraded_latency_ms),
           down_latency_ms = COALESCE($4, down_latency_ms),
           updated_at = now()
       WHERE component_code = $5
       RETURNING *`,
      [
        body.degradedSuccessPct ?? null,
        body.downSuccessPct ?? null,
        body.degradedLatencyMs ?? null,
        body.downLatencyMs ?? null,
        componentCode,
      ],
    );
    if (res.rowCount === 0) throw new NotFoundException('Component threshold not found');
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, 'control.status_threshold_updated', 'status_threshold', $2, $3::jsonb)`,
      [staffUserId, componentCode, JSON.stringify(body)],
    );
    return res.rows[0];
  }

  async createStatusIncident(
    staffUserId: string,
    body: {
      title: string;
      componentCode: string;
      kind?: 'incident' | 'maintenance';
      severity?: 'minor' | 'major' | 'critical';
      status?: string;
      message: string;
      scheduledFor?: string;
    },
  ) {
    if (!body.title?.trim() || !body.message?.trim()) {
      throw new BadRequestException('Title and message are required');
    }
    const res = await this.pool.query(
      `INSERT INTO sika.status_incidents
         (title, component_code, kind, severity, status, message, scheduled_for, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        body.title.trim(),
        body.componentCode || 'mtn_momo',
        body.kind ?? 'incident',
        body.severity ?? 'minor',
        body.status ?? (body.kind === 'maintenance' ? 'scheduled' : 'investigating'),
        body.message.trim(),
        body.scheduledFor ?? null,
        staffUserId,
      ],
    );
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, 'control.status_incident_created', 'status_incident', $2, $3::jsonb)`,
      [staffUserId, res.rows[0]!.id, JSON.stringify({ title: body.title.trim(), componentCode: body.componentCode })],
    );
    return res.rows[0];
  }

  async updateStatusIncident(
    id: string,
    staffUserId: string,
    body: { status: string; message?: string },
  ) {
    const resolvedAt = body.status === 'resolved' || body.status === 'completed' ? 'now()' : 'NULL';
    const res = await this.pool.query(
      `UPDATE sika.status_incidents
       SET status = $1,
           message = COALESCE($2, message),
           resolved_at = ${resolvedAt},
           updated_at = now()
       WHERE id = $3
       RETURNING *`,
      [body.status, body.message?.trim() || null, id],
    );
    if (res.rowCount === 0) throw new NotFoundException('Incident not found');
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, 'control.status_incident_updated', 'status_incident', $2, $3::jsonb)`,
      [staffUserId, id, JSON.stringify(body)],
    );
    return res.rows[0];
  }

  // =========================================================================
  // E. MERCHANT HEALTH SCORE
  // =========================================================================

  async getHealthConfig() {
    const res = await this.pool.query(`SELECT * FROM sika.merchant_health_config WHERE id = 1`);
    return res.rows[0] ?? { id: 1, amber_threshold: 70, red_threshold: 45 };
  }

  async updateHealthConfig(
    staffUserId: string,
    body: { amberThreshold: number; redThreshold: number },
  ) {
    if (body.redThreshold >= body.amberThreshold) {
      throw new BadRequestException('redThreshold must be less than amberThreshold');
    }
    const res = await this.pool.query(
      `UPDATE sika.merchant_health_config
       SET amber_threshold = $1, red_threshold = $2, updated_by = $3, updated_at = now()
       WHERE id = 1 RETURNING *`,
      [body.amberThreshold, body.redThreshold, staffUserId],
    );
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, 'control.health_config_updated', 'merchant_health_config', '1', $2::jsonb)`,
      [staffUserId, JSON.stringify(body)],
    );
    return res.rows[0];
  }

  async recalculateMerchantHealthScores(targetOrgId?: string) {
    const cfg = await this.getHealthConfig();
    const orgsRes = await this.pool.query<{ id: string; display_name: string }>(
      targetOrgId
        ? `SELECT id, display_name FROM sika.organizations WHERE id = $1 AND type = 'merchant'`
        : `SELECT id, display_name FROM sika.organizations WHERE type = 'merchant' AND status IN ('live', 'test', 'pending_review')`,
      targetOrgId ? [targetOrgId] : [],
    );

    const results: Array<{ organizationId: string; score: number; band: string; topReasons: string[] }> = [];

    for (const org of orgsRes.rows) {
      const [payStats, refundStats, disputeStats, ticketStats, kycStats, whStats, payoutChangeStats] =
        await Promise.all([
          this.pool.query<{
            total_7d: number;
            failed_7d: number;
            high_risk_7d: number;
            vol_24h: string;
            vol_30d: string;
          }>(
            `SELECT
               COUNT(*) FILTER (WHERE created_at >= now() - interval '7 days')::int AS total_7d,
               COUNT(*) FILTER (WHERE created_at >= now() - interval '7 days' AND status = 'failed')::int AS failed_7d,
               COUNT(*) FILTER (WHERE created_at >= now() - interval '7 days' AND COALESCE(risk_score, 0) >= 60)::int AS high_risk_7d,
               COALESCE(SUM(amount_minor) FILTER (WHERE created_at >= now() - interval '24 hours' AND status = 'succeeded'), 0)::text AS vol_24h,
               COALESCE(SUM(amount_minor) FILTER (WHERE created_at >= now() - interval '30 days' AND status = 'succeeded'), 0)::text AS vol_30d
             FROM sika.payments WHERE organization_id = $1`,
            [org.id],
          ),
          this.pool.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM sika.refunds r
             JOIN sika.payments p ON p.id = r.payment_id
             WHERE p.organization_id = $1 AND r.created_at >= now() - interval '30 days'`,
            [org.id],
          ),
          this.pool.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM sika.disputes d
             JOIN sika.payments p ON p.id = d.payment_id
             WHERE p.organization_id = $1 AND d.opened_at >= now() - interval '30 days'`,
            [org.id],
          ),
          this.pool.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM sika.support_tickets
             WHERE organization_id = $1 AND status IN ('open', 'in_progress')`,
            [org.id],
          ),
          this.pool.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM sika.kyc_documents
             WHERE organization_id = $1 AND expires_at IS NOT NULL AND expires_at <= now() + interval '30 days'`,
            [org.id],
          ),
          this.pool.query<{ total: number; failed: number }>(
            `SELECT COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE wd.status IN ('failed', 'gave_up'))::int AS failed
             FROM sika.webhook_deliveries wd
             JOIN sika.webhook_endpoints we ON we.id = wd.endpoint_id
             WHERE we.organization_id = $1 AND wd.created_at >= now() - interval '7 days'`,
            [org.id],
          ),
          this.pool.query<{ changed_recently: boolean }>(
            `SELECT EXISTS(
               SELECT 1 FROM sika.settlement_accounts
               WHERE organization_id = $1 AND created_at > now() - interval '48 hours'
             ) AS changed_recently`,
            [org.id],
          ),
        ]);

      const ps = payStats.rows[0]!;
      const total = Math.max(1, ps.total_7d);
      const declineRate = ps.total_7d > 0 ? ps.failed_7d / total : 0;
      const refundRate = ps.total_7d > 0 ? (refundStats.rows[0]?.cnt ?? 0) / total : 0;
      const disputeRate = ps.total_7d > 0 ? (disputeStats.rows[0]?.cnt ?? 0) / total : 0;
      const highRiskShare = ps.total_7d > 0 ? ps.high_risk_7d / total : 0;
      const avgDaily30d = Number(BigInt(ps.vol_30d) / 30n);
      const vol24h = Number(BigInt(ps.vol_24h));
      const spikeRatio = avgDaily30d > 0 ? vol24h / avgDaily30d : 1;
      const openComplaints = ticketStats.rows[0]?.cnt ?? 0;
      const expiringKyc = kycStats.rows[0]?.cnt ?? 0;
      const whTotal = whStats.rows[0]?.total ?? 0;
      const whFailRate = whTotal > 0 ? (whStats.rows[0]?.failed ?? 0) / whTotal : 0;
      const payoutChanged = payoutChangeStats.rows[0]?.changed_recently ?? false;

      const deductions: Array<{ pts: number; reason: string; action?: string }> = [];
      if (refundRate > 0.05) deductions.push({ pts: Math.min(25, Math.round(refundRate * 100)), reason: `High refund rate (${Math.round(refundRate * 100)}%)`, action: 'reserve' });
      if (disputeRate > 0.02) deductions.push({ pts: Math.min(30, Math.round(disputeRate * 200)), reason: `Elevated dispute/chargeback rate (${Math.round(disputeRate * 100)}%)`, action: 'hold_payouts' });
      if (declineRate > 0.25) deductions.push({ pts: Math.min(20, Math.round(declineRate * 40)), reason: `High payment decline rate (${Math.round(declineRate * 100)}%)` });
      if (spikeRatio > 3 && vol24h > 0) deductions.push({ pts: 15, reason: `24h volume spike (${spikeRatio.toFixed(1)}x 30-day daily average)`, action: 'lower_limits' });
      if (highRiskShare > 0.2) deductions.push({ pts: 15, reason: `High share of flagged payments (${Math.round(highRiskShare * 100)}%)`, action: 'reserve' });
      if (openComplaints >= 3) deductions.push({ pts: Math.min(15, openComplaints * 3), reason: `${openComplaints} open customer/merchant complaints` });
      if (expiringKyc > 0) deductions.push({ pts: 10, reason: `${expiringKyc} KYC document(s) expiring or expired` });
      if (whFailRate > 0.25) deductions.push({ pts: 10, reason: `Webhook delivery failure rate ${Math.round(whFailRate * 100)}%` });
      if (payoutChanged) deductions.push({ pts: 8, reason: 'Recent payout bank/MoMo account change within 48h cooldown' });

      deductions.sort((a, b) => b.pts - a.pts);
      const totalPenalty = deductions.reduce((s, d) => s + d.pts, 0);
      const score = Math.max(0, Math.min(100, 100 - totalPenalty));
      const band: 'healthy' | 'amber' | 'red' =
        score < cfg.red_threshold ? 'red' : score < cfg.amber_threshold ? 'amber' : 'healthy';
      const topReasons = deductions.slice(0, 3).map((d) => d.reason);
      const suggestedActions = Array.from(new Set(deductions.map((d) => d.action).filter(Boolean)));

      await withTransaction(this.pool, async (client) => {
        await client.query(
          `INSERT INTO sika.merchant_health_scores
             (organization_id, score, band, top_reasons, metrics, suggested_actions)
           VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb)`,
          [
            org.id,
            score,
            band,
            JSON.stringify(topReasons),
            JSON.stringify({
              refundRate,
              disputeRate,
              declineRate,
              spikeRatio,
              highRiskShare,
              openComplaints,
              expiringKyc,
              whFailRate,
            }),
            JSON.stringify(suggestedActions),
          ],
        );

        // NEVER suspend or hold money automatically! Only alert (amber) or open a human review case (red).
        if (band === 'red') {
          const existingCase = await client.query(
            `SELECT rc.id
             FROM sika.review_cases rc
             JOIN sika.risk_assessments ra ON ra.id = rc.assessment_id
             WHERE ra.organization_id = $1 AND rc.status = 'open'
             LIMIT 1`,
            [org.id],
          );
          if (existingCase.rowCount === 0) {
            const assessRes = await client.query(
              `INSERT INTO sika.risk_assessments
                 (subject_type, subject_id, organization_id, score, decision, signals)
               VALUES ('signup', $1, $1, $2, 'review', $3::jsonb)
               RETURNING id`,
              [org.id, 100 - score, JSON.stringify({ band, topReasons, suggestedActions })],
            );
            await client.query(
              `INSERT INTO sika.review_cases (assessment_id, decision_note)
               VALUES ($1, $2)`,
              [
                assessRes.rows[0]!.id,
                `Merchant health dropped to ${score}/100 (RED). Suggested human actions: ${suggestedActions.join(', ') || 'manual review'}.`,
              ],
            );
          }
        }
      });

      results.push({ organizationId: org.id, score, band, topReasons });
    }

    return { recalculated: results.length, results };
  }

  async getAtRiskMerchants() {
    const res = await this.pool.query(
      `SELECT DISTINCT ON (mhs.organization_id)
              mhs.organization_id, o.public_id, o.display_name, o.status AS org_status,
              mhs.score, mhs.band, mhs.top_reasons, mhs.suggested_actions, mhs.calculated_at
       FROM sika.merchant_health_scores mhs
       JOIN sika.organizations o ON o.id = mhs.organization_id
       ORDER BY mhs.organization_id, mhs.calculated_at DESC`,
    );
    return res.rows
      .filter((r) => r.band === 'amber' || r.band === 'red')
      .sort((a, b) => Number(a.score) - Number(b.score));
  }

  async getMerchantHealth(orgId: string) {
    const res = await this.pool.query(
      `SELECT id, score, band, top_reasons, metrics, suggested_actions, calculated_at
       FROM sika.merchant_health_scores
       WHERE organization_id = $1
       ORDER BY calculated_at DESC
       LIMIT 30`,
      [orgId],
    );
    return {
      latest: res.rows[0] ?? null,
      history: [...res.rows].reverse(),
    };
  }
}
