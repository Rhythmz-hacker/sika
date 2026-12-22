import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type pg from 'pg';
import { withTransaction } from '@sika/ledger';
import { PG_POOL } from '../database/database.module.js';

@Injectable()
export class ControlRiskService {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async getRiskOverview() {
    const [cases, rules, blocklist, amlCases, privacyReqs, monitoring] = await Promise.all([
      this.pool.query(
        `SELECT rc.id, ra.subject_type AS entity_type, ra.subject_id AS entity_id,
                ra.score, ra.signals, rc.status, rc.decision_note AS notes,
                rc.opened_at AS created_at, rc.decided_at
         FROM sika.review_cases rc
         JOIN sika.risk_assessments ra ON ra.id = rc.assessment_id
         ORDER BY CASE WHEN rc.status = 'open' THEN 0 ELSE 1 END, rc.opened_at DESC
         LIMIT 50`,
      ),
      this.pool.query(
        `SELECT id, code, description, applies_to, weight, active, updated_at
         FROM sika.risk_rules
         ORDER BY code ASC`,
      ),
      this.pool.query(
        `SELECT id, kind, value_hash, reason, expires_at, created_at
         FROM sika.blocklist_entries
         ORDER BY created_at DESC
         LIMIT 50`,
      ),
      this.pool.query(
        `SELECT id, subject_type, subject_id, case_type, summary, status, filed_at, created_at
         FROM sika.aml_cases
         ORDER BY created_at DESC
         LIMIT 50`,
      ),
      this.pool.query(
        `SELECT pr.id, pr.user_id, u.full_name, pr.request_type, pr.status, pr.due_at, pr.created_at
         FROM sika.privacy_requests pr
         JOIN sika.users u ON u.id = pr.user_id
         ORDER BY pr.created_at DESC
         LIMIT 50`,
      ),
      this.pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM sika.users WHERE failed_pin_count >= 3) AS locked_pin_users,
           (SELECT COUNT(*)::int FROM sika.users WHERE failed_login_count >= 5) AS locked_login_users,
           (SELECT COUNT(*)::int FROM sika.review_cases WHERE status = 'open') AS open_review_cases`,
      ),
    ]);

    return {
      reviewCases: cases.rows,
      riskRules: rules.rows,
      blocklist: blocklist.rows,
      amlCases: amlCases.rows,
      privacyRequests: privacyReqs.rows,
      monitoring: monitoring.rows[0] ?? { locked_pin_users: 0, locked_login_users: 0, open_review_cases: 0 },
    };
  }

  async decideReviewCase(
    caseId: string,
    staffUserId: string,
    decision: 'approved' | 'rejected' | 'escalated',
    reason: string,
  ) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    return withTransaction(this.pool, async (client) => {
      const existing = await client.query(`SELECT id, status FROM sika.review_cases WHERE id = $1 FOR UPDATE`, [caseId]);
      if (existing.rowCount === 0) throw new NotFoundException('Review case not found');
      await client.query(
        `UPDATE sika.review_cases
         SET status = $1::sika.case_status, decision_note = $2, decided_by = $3, decided_at = now()
         WHERE id = $4`,
        [decision, reason.trim(), staffUserId, caseId],
      );
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, 'control.review_case_decided', 'review_case', $2, $3::jsonb, $4::jsonb)`,
        [
          staffUserId,
          caseId,
          JSON.stringify({ status: existing.rows[0]!.status }),
          JSON.stringify({ status: decision, reason: reason.trim() }),
        ],
      );
      return { id: caseId, status: decision };
    });
  }

  async updateRiskRule(
    ruleId: string,
    staffUserId: string,
    body: { active?: boolean; weight?: number; reason: string },
  ) {
    if (!body.reason?.trim()) throw new BadRequestException('reason is required');
    return withTransaction(this.pool, async (client) => {
      const cur = await client.query(`SELECT id, active, weight FROM sika.risk_rules WHERE id = $1 FOR UPDATE`, [ruleId]);
      if (cur.rowCount === 0) throw new NotFoundException('Risk rule not found');
      const nextActive = body.active ?? cur.rows[0]!.active;
      const nextWeight = body.weight ?? cur.rows[0]!.weight;
      await client.query(
        `UPDATE sika.risk_rules SET active = $1, weight = $2, updated_by = $3 WHERE id = $4`,
        [nextActive, nextWeight, staffUserId, ruleId],
      );
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, 'control.risk_rule_updated', 'risk_rule', $2, $3::jsonb, $4::jsonb)`,
        [
          staffUserId,
          ruleId,
          JSON.stringify(cur.rows[0]),
          JSON.stringify({ active: nextActive, weight: nextWeight, reason: body.reason.trim() }),
        ],
      );
      return { id: ruleId, active: nextActive, weight: nextWeight };
    });
  }

  async addBlocklistEntry(
    staffUserId: string,
    body: { kind: string; valueHash: string; reason: string; expiresAt?: string },
  ) {
    if (!body.reason?.trim() || !body.valueHash?.trim()) {
      throw new BadRequestException('kind, valueHash, and reason are required');
    }
    return withTransaction(this.pool, async (client) => {
      const res = await client.query(
        `INSERT INTO sika.blocklist_entries (kind, value_hash, reason, expires_at, added_by)
         VALUES ($1::sika.blocklist_kind, $2, $3, $4, $5)
         RETURNING id, kind, value_hash, reason, expires_at, created_at`,
        [body.kind, body.valueHash.trim(), body.reason.trim(), body.expiresAt ?? null, staffUserId],
      );
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
         VALUES ('user', $1, 'control.blocklist_added', 'blocklist_entry', $2, $3::jsonb)`,
        [staffUserId, res.rows[0]!.id, JSON.stringify({ kind: body.kind, reason: body.reason.trim() })],
      );
      return res.rows[0];
    });
  }

  async removeBlocklistEntry(entryId: string, staffUserId: string, reason: string) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    return withTransaction(this.pool, async (client) => {
      const cur = await client.query(`SELECT id, kind FROM sika.blocklist_entries WHERE id = $1`, [entryId]);
      if (cur.rowCount === 0) throw new NotFoundException('Blocklist entry not found');
      await client.query(`UPDATE sika.blocklist_entries SET expires_at = now() WHERE id = $1`, [entryId]);
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
         VALUES ('user', $1, 'control.blocklist_expired', 'blocklist_entry', $2, $3::jsonb)`,
        [staffUserId, entryId, JSON.stringify({ reason: reason.trim() })],
      );
      return { id: entryId, expired: true };
    });
  }

  async createAmlCase(
    staffUserId: string,
    body: { subjectType: string; subjectId?: string; caseType: string; summary: string },
  ) {
    if (!body.summary?.trim() || !body.caseType?.trim()) {
      throw new BadRequestException('caseType and summary are required');
    }
    return withTransaction(this.pool, async (client) => {
      const res = await client.query(
        `INSERT INTO sika.aml_cases (subject_type, subject_id, case_type, summary, created_by)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [body.subjectType || 'user', body.subjectId ?? null, body.caseType.trim(), body.summary.trim(), staffUserId],
      );
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
         VALUES ('user', $1, 'control.aml_case_created', 'aml_case', $2, $3::jsonb)`,
        [staffUserId, res.rows[0]!.id, JSON.stringify({ caseType: body.caseType, summary: body.summary.trim() })],
      );
      return res.rows[0];
    });
  }

  async advanceAmlCase(
    caseId: string,
    staffUserId: string,
    status: 'review' | 'filed',
    reason: string,
  ) {
    if (!reason?.trim()) throw new BadRequestException('reason is required');
    return withTransaction(this.pool, async (client) => {
      const cur = await client.query(`SELECT id, status FROM sika.aml_cases WHERE id = $1 FOR UPDATE`, [caseId]);
      if (cur.rowCount === 0) throw new NotFoundException('AML case not found');
      const prev = cur.rows[0]!.status as string;
      if ((status === 'review' && prev !== 'draft') || (status === 'filed' && prev !== 'review')) {
        throw new BadRequestException(`Invalid AML transition ${prev} -> ${status}`);
      }
      await client.query(
        `UPDATE sika.aml_cases
         SET status = $1, reviewed_by = $2, filed_at = CASE WHEN $1 = 'filed' THEN now() ELSE filed_at END, updated_at = now()
         WHERE id = $3`,
        [status, staffUserId, caseId],
      );
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, 'control.aml_case_advanced', 'aml_case', $2, $3::jsonb, $4::jsonb)`,
        [staffUserId, caseId, JSON.stringify({ status: prev }), JSON.stringify({ status, reason: reason.trim() })],
      );
      return { id: caseId, status };
    });
  }

  async createPrivacyRequest(
    staffUserId: string,
    body: { userId: string; requestType: 'export' | 'delete'; notes?: string },
  ) {
    const res = await this.pool.query(
      `INSERT INTO sika.privacy_requests (user_id, request_type, notes)
       VALUES ($1, $2, $3) RETURNING *`,
      [body.userId, body.requestType, body.notes ?? null],
    );
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, 'control.privacy_request_created', 'privacy_request', $2, $3::jsonb)`,
      [staffUserId, res.rows[0]!.id, JSON.stringify({ userId: body.userId, requestType: body.requestType })],
    );
    return res.rows[0];
  }

  async completePrivacyRequest(
    reqId: string,
    staffUserId: string,
    status: 'completed' | 'rejected',
    notes: string,
  ) {
    if (!notes?.trim()) throw new BadRequestException('notes/reason is required');
    const res = await this.pool.query(
      `UPDATE sika.privacy_requests
       SET status = $1, completed_by = $2, notes = $3, completed_at = now()
       WHERE id = $4 RETURNING id, status`,
      [status, staffUserId, notes.trim(), reqId],
    );
    if (res.rowCount === 0) throw new NotFoundException('Privacy request not found');
    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, 'control.privacy_request_decided', 'privacy_request', $2, $3::jsonb)`,
      [staffUserId, reqId, JSON.stringify({ status, notes: notes.trim() })],
    );
    return res.rows[0];
  }
}
