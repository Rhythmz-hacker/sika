import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type pg from 'pg';
import { PG_POOL } from '../database/database.module.js';

@Injectable()
export class ControlTransactionsService {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async listPayments(filters: { status?: string; rail?: string; livemode?: string; q?: string }) {
    const conds: string[] = [];
    const params: unknown[] = [];
    if (filters.status) {
      params.push(filters.status);
      conds.push(`p.status = $${params.length}::sika.payment_status`);
    }
    if (filters.rail) {
      params.push(filters.rail);
      conds.push(`p.rail = $${params.length}::sika.rail_code`);
    }
    if (filters.livemode === 'true' || filters.livemode === 'false') {
      params.push(filters.livemode === 'true');
      conds.push(`p.livemode = $${params.length}`);
    }
    if (filters.q?.trim()) {
      params.push(`%${filters.q.trim()}%`);
      conds.push(`(p.reference ILIKE $${params.length} OR o.display_name ILIKE $${params.length})`);
    }
    const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
    const res = await this.pool.query(
      `SELECT p.id, p.reference, p.amount_minor, p.fee_minor, p.net_minor, p.currency,
              p.rail, p.channel, p.status, p.livemode, p.created_at,
              o.id AS organization_id, o.display_name AS merchant_name, o.public_id AS merchant_public_id
       FROM sika.payments p
       JOIN sika.organizations o ON o.id = p.organization_id
       ${where}
       ORDER BY p.created_at DESC
       LIMIT 100`,
      params,
    );
    return res.rows;
  }

  async getPaymentTimeline(paymentId: string) {
    const payRes = await this.pool.query(
      `SELECT p.*, o.display_name AS merchant_name, o.public_id AS merchant_public_id
       FROM sika.payments p
       JOIN sika.organizations o ON o.id = p.organization_id
       WHERE p.id = $1`,
      [paymentId],
    );
    if (payRes.rowCount === 0) throw new NotFoundException('Payment not found');

    const [historyRes, attemptsRes, refundsRes, ledgerRes, riskRes] = await Promise.all([
      this.pool.query(
        `SELECT id, from_status, to_status, reason, changed_at AS created_at
         FROM sika.payment_status_history WHERE payment_id = $1 ORDER BY id ASC`,
        [paymentId],
      ),
      this.pool.query(
        `SELECT pa.*, pr.code AS provider_code, pr.name AS provider_name
         FROM sika.payment_attempts pa
         JOIN sika.providers pr ON pr.id = pa.provider_id
         WHERE pa.payment_id = $1 ORDER BY pa.attempt_number ASC`,
        [paymentId],
      ),
      this.pool.query(
        `SELECT id, reference, amount_minor, currency, status, reason, created_at
         FROM sika.refunds WHERE payment_id = $1 ORDER BY created_at DESC`,
        [paymentId],
      ),
      this.pool.query(
        `SELECT lt.id AS transaction_id, lt.type, lt.description, lt.idempotency_key, lt.posted_at AS created_at,
                le.account_id, le.direction, le.amount_minor, la.name AS account_name, la.purpose
         FROM sika.ledger_transactions lt
         JOIN sika.ledger_entries le ON le.transaction_id = lt.id
         JOIN sika.ledger_accounts la ON la.id = le.account_id
         WHERE lt.source_type = 'payment' AND lt.source_id = $1
         ORDER BY lt.posted_at ASC, le.id ASC`,
        [paymentId],
      ),
      this.pool.query(
        `SELECT id, score, decision, signals, created_at
         FROM sika.risk_assessments WHERE subject_type = 'payment' AND subject_id = $1`,
        [paymentId],
      ),
    ]);

    const refs = attemptsRes.rows
      .map((a) => a.provider_reference as string | null)
      .filter((r): r is string => Boolean(r));
    const callbacksRes =
      refs.length > 0
        ? await this.pool.query(
            `SELECT id, provider_id, provider_reference, signature_valid, body, received_at, processed_at, processing_error
             FROM sika.provider_callbacks
             WHERE provider_reference = ANY($1::text[])
             ORDER BY received_at ASC`,
            [refs],
          )
        : { rows: [] };

    const webhooksRes = await this.pool.query(
      `SELECT e.type AS event_type, wd.id, wd.status, wd.attempt_count, wd.last_http_status, wd.created_at
       FROM sika.events e
       LEFT JOIN sika.webhook_deliveries wd ON wd.event_id = e.id
       WHERE e.entity_type = 'payment' AND e.entity_id = $1
       ORDER BY e.created_at ASC`,
      [paymentId],
    );

    return {
      payment: payRes.rows[0],
      routingDecision: (payRes.rows[0] as { routing_decision?: unknown })?.routing_decision ?? null,
      statusHistory: historyRes.rows,
      attempts: attemptsRes.rows,
      callbacks: callbacksRes.rows,
      refunds: refundsRes.rows,
      ledgerEntries: ledgerRes.rows,
      riskAssessments: riskRes.rows,
      webhookDeliveries: webhooksRes.rows,
    };
  }

  async queryStuckPayment(paymentId: string, staffUserId: string, reason?: string) {
    const payRes = await this.pool.query(`SELECT id, reference, status FROM sika.payments WHERE id = $1`, [
      paymentId,
    ]);
    if (payRes.rowCount === 0) throw new NotFoundException('Payment not found');
    const p = payRes.rows[0]!;

    await this.pool.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('user', $1, 'control.payment_provider_queried', 'payment', $2, $3::jsonb)`,
      [staffUserId, paymentId, JSON.stringify({ reference: p.reference, status: p.status, reason: reason ?? 'manual_query' })],
    );

    return {
      paymentId,
      reference: p.reference,
      currentStatus: p.status,
      queriedAt: new Date().toISOString(),
    };
  }

  async listOtherTransactions(maskPersonal = false) {
    const maskVal = (v: string | null) =>
      !v || !maskPersonal ? v : v.length <= 4 ? '****' : `${v.slice(0, 4)}****${v.slice(-3)}`;
    const [refunds, disputes, transfers, billPayments, paymentLinks, ussdSessions, stuck] =
      await Promise.all([
        this.pool.query(
          `SELECT r.id, r.reference, r.amount_minor, r.currency, r.status, r.created_at, p.reference AS payment_reference
           FROM sika.refunds r JOIN sika.payments p ON p.id = r.payment_id ORDER BY r.created_at DESC LIMIT 50`,
        ),
        this.pool.query(
          `SELECT d.id, d.reason_code, d.amount_minor, d.status, d.evidence_due_at, d.opened_at, p.reference AS payment_reference
           FROM sika.disputes d JOIN sika.payments p ON p.id = d.payment_id ORDER BY d.opened_at DESC LIMIT 50`,
        ),
        this.pool.query(
          `SELECT id, reference, kind, amount_minor, currency, status, created_at
           FROM sika.transfers ORDER BY created_at DESC LIMIT 50`,
        ),
        this.pool.query(
          `SELECT id, reference, biller_id, customer_account, amount_minor, status, created_at
           FROM sika.bill_payments ORDER BY created_at DESC LIMIT 50`,
        ),
        this.pool.query(
          `SELECT pl.id, pl.slug, pl.title, pl.amount_minor, pl.active, pl.created_at, o.display_name AS merchant_name
           FROM sika.payment_links pl JOIN sika.organizations o ON o.id = pl.organization_id ORDER BY pl.created_at DESC LIMIT 50`,
        ),
        this.pool.query(
          `SELECT id, session_id, phone_e164, state, started_at
           FROM sika.ussd_sessions ORDER BY started_at DESC LIMIT 50`,
        ),
        this.pool.query(
          `SELECT id, reference, amount_minor, rail, status, created_at
           FROM sika.payments
           WHERE status IN ('initiated', 'pending') AND created_at < now() - interval '10 minutes'
           ORDER BY created_at ASC LIMIT 50`,
        ),
      ]);

    return {
      refunds: refunds.rows,
      disputes: disputes.rows,
      transfers: transfers.rows,
      billPayments: billPayments.rows.map((r) => ({ ...r, customer_account: maskVal(r.customer_account) })),
      paymentLinks: paymentLinks.rows,
      ussdSessions: ussdSessions.rows.map((r) => ({ ...r, phone_e164: maskVal(r.phone_e164) })),
      stuckPayments: stuck.rows,
    };
  }
}
