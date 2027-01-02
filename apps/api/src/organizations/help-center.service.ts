import { randomInt, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type pg from 'pg';
import { PG_POOL } from '../database/database.module.js';
import { StorageService } from '../storage/storage.service.js';

export interface DeclineExplanation {
  code: string;
  title: string;
  explanation: string;
  customerAction: string;
}

const DECLINE_EXPLANATIONS: Record<string, Omit<DeclineExplanation, 'code'>> = {
  pin_timeout: {
    title: 'Approval prompt timed out',
    explanation: 'The customer did not enter their Mobile Money PIN before the 3-minute prompt expired.',
    customerAction: 'Ask the customer to retry and approve the prompt on their phone (*170# on MTN, *110# on Telecel/AT).',
  },
  insufficient_funds: {
    title: 'Insufficient wallet or card balance',
    explanation: 'The customer’s Mobile Money wallet or card did not have enough balance to cover the payment.',
    customerAction: 'Ask the customer to top up their wallet or use a different payment method.',
  },
  declined: {
    title: 'Payment declined by customer or issuer',
    explanation: 'The customer cancelled the prompt or their bank/telco declined the charge.',
    customerAction: 'Ask the customer to confirm they want to pay and retry.',
  },
  wrong_pin: {
    title: 'Incorrect Mobile Money PIN',
    explanation: 'The customer entered an incorrect PIN during approval.',
    customerAction: 'Ask the customer to retry carefully; 3 wrong PINs may lock their wallet.',
  },
  limit_exceeded: {
    title: 'Daily wallet or card limit reached',
    explanation: 'This payment exceeds the customer’s telco or bank transaction limit.',
    customerAction: 'Ask the customer to split the payment or try another wallet/card.',
  },
  blocked: {
    title: 'Blocked by risk checks',
    explanation: 'Sika’s automated risk or velocity checks blocked this attempt.',
    customerAction: 'Contact Sika Support with the payment reference if this is a genuine customer.',
  },
  provider_error: {
    title: 'Mobile network or acquirer temporary error',
    explanation: 'The telco or card network returned a temporary error.',
    customerAction: 'Ask the customer to wait a moment and try again.',
  },
};

export function explainDeclineCode(code: string | null | undefined): DeclineExplanation {
  const normalized = (code ?? 'declined').toLowerCase().trim();
  const hit = DECLINE_EXPLANATIONS[normalized];
  if (hit) {
    return { code: normalized, ...hit };
  }
  return {
    code: normalized,
    title: 'Payment could not be completed',
    explanation: 'The payment was not approved by the customer’s payment provider.',
    customerAction: 'Ask the customer to check their balance and retry.',
  };
}

@Injectable()
export class HelpCenterService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  async listArticles(context?: string, q?: string) {
    const conds: string[] = ['active = true'];
    const params: unknown[] = [];
    if (context?.trim()) {
      params.push(context.trim());
      conds.push(`context_key = $${params.length}`);
    }
    if (q?.trim()) {
      params.push(`%${q.trim()}%`);
      conds.push(`(title ILIKE $${params.length} OR summary ILIKE $${params.length} OR body ILIKE $${params.length})`);
    }
    const res = await this.pool.query(
      `SELECT id, slug, context_key, title, summary, body, created_at
       FROM sika.help_articles
       WHERE ${conds.join(' AND ')}
       ORDER BY created_at ASC`,
      params,
    );
    return res.rows;
  }

  async explainPaymentFailure(orgId: string, reference: string) {
    const res = await this.pool.query(
      `SELECT id, reference, status, failure_code, failure_message, rail, amount_minor, currency
       FROM sika.payments
       WHERE organization_id = $1 AND reference = $2`,
      [orgId, reference],
    );
    if (res.rowCount === 0) throw new NotFoundException('Payment not found');
    const p = res.rows[0]!;
    return {
      reference: p.reference,
      status: p.status,
      ...explainDeclineCode(p.failure_code as string | null),
      rawMessage: p.failure_message ?? null,
    };
  }

  async getPayoutTracker(orgId: string, livemode: boolean) {
    const [saRes, payoutsRes] = await Promise.all([
      this.pool.query<{ blocked: boolean }>(
        `SELECT EXISTS(
           SELECT 1 FROM sika.settlement_accounts
           WHERE organization_id = $1 AND created_at > now() - interval '48 hours'
         ) AS blocked`,
        [orgId],
      ),
      this.pool.query(
        `SELECT id, reference, amount_minor, currency, status, failure_reason,
                approved_by, paid_at, created_at
         FROM sika.payouts
         WHERE organization_id = $1
         ORDER BY created_at DESC
         LIMIT 50`,
        [orgId],
      ),
    ]);

    const has48hHold = Boolean(saRes.rows[0]?.blocked);

    return payoutsRes.rows.map((p) => {
      let stage: 'scheduled' | 'approved' | 'sent' | 'received' | 'failed' = 'scheduled';
      let delayReason: string | null = null;
      const createdAt = new Date(p.created_at as string);
      let expectedAt = new Date(createdAt.getTime() + 24 * 3600 * 1000).toISOString();

      if (p.status === 'paid') {
        stage = 'received';
        expectedAt = (p.paid_at as string) ?? expectedAt;
      } else if (p.status === 'failed' || p.status === 'returned' || p.status === 'cancelled') {
        stage = 'failed';
        delayReason = (p.failure_reason as string) ?? 'Payout could not be completed by the receiving bank or MoMo network.';
      } else if (p.status === 'processing') {
        stage = 'sent';
        expectedAt = new Date(createdAt.getTime() + 2 * 3600 * 1000).toISOString();
      } else if (p.status === 'approved' || p.approved_by) {
        stage = 'approved';
        if (has48hHold) {
          delayReason = '48-hour security cooldown is active after a payout account change.';
        }
      } else {
        stage = 'scheduled';
        if (has48hHold) {
          delayReason = '48-hour security cooldown is active after a payout account change.';
        } else if (p.status === 'pending_approval') {
          delayReason = 'Waiting for second approver sign-off.';
        }
      }

      return {
        ...p,
        stage,
        expectedAt,
        delayReason,
      };
    });
  }

  async listTickets(orgId: string) {
    const res = await this.pool.query(
      `SELECT t.id, t.ticket_number, t.category, t.subject, t.description, t.status,
              t.priority, t.sla_due_at, t.resolved_at, t.rating, t.rating_comment,
              t.payment_id, p.reference AS payment_reference, t.created_at, t.updated_at
       FROM sika.support_tickets t
       LEFT JOIN sika.payments p ON p.id = t.payment_id
       WHERE t.organization_id = $1
       ORDER BY t.created_at DESC
       LIMIT 100`,
      [orgId],
    );
    return res.rows;
  }

  async getTicketDetail(orgId: string, ticketId: string) {
    const tRes = await this.pool.query(
      `SELECT * FROM sika.support_tickets WHERE id = $1 AND organization_id = $2`,
      [ticketId, orgId],
    );
    if (tRes.rowCount === 0) throw new NotFoundException('Ticket not found');
    const msgsRes = await this.pool.query(
      `SELECT id, sender_type, body, attachment_key, attachment_name, created_at
       FROM sika.support_ticket_messages
       WHERE ticket_id = $1 AND internal_only = false
       ORDER BY created_at ASC`,
      [ticketId],
    );
    return { ticket: tRes.rows[0], messages: msgsRes.rows };
  }

  async createTicket(
    orgId: string,
    userId: string,
    input: {
      category?: string;
      subject: string;
      description: string;
      paymentReference?: string;
      priority?: string;
    },
    file?: { buffer: Buffer; originalname: string; mimetype: string },
  ) {
    if (!input.subject?.trim() || !input.description?.trim()) {
      throw new BadRequestException('Subject and description are required');
    }
    let paymentId: string | null = null;
    let customerPhone: string | null = null;
    if (input.paymentReference?.trim()) {
      const pRes = await this.pool.query(
        `SELECT id, payer_phone_e164 FROM sika.payments WHERE organization_id = $1 AND reference = $2`,
        [orgId, input.paymentReference.trim()],
      );
      if (pRes.rowCount && pRes.rowCount > 0) {
        paymentId = pRes.rows[0]!.id as string;
        customerPhone = (pRes.rows[0]!.payer_phone_e164 as string | null) ?? null;
      }
    }

    const ticketNumber = `TKT-${Date.now().toString(36).toUpperCase()}-${randomInt(100, 999)}`;
    const allowedCats = new Set(['payment_failed', 'refund', 'dispute', 'payout_delay', 'complaint', 'other']);
    const category = input.category && allowedCats.has(input.category) ? input.category : 'other';
    const allowedPrio = new Set(['low', 'normal', 'high', 'urgent']);
    const priority = input.priority && allowedPrio.has(input.priority) ? input.priority : 'normal';

    const tRes = await this.pool.query(
      `INSERT INTO sika.support_tickets
         (ticket_number, organization_id, customer_phone_e164, payment_id, category, subject, description, priority, created_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        ticketNumber,
        orgId,
        customerPhone,
        paymentId,
        category,
        input.subject.trim(),
        input.description.trim(),
        priority,
        userId,
      ],
    );
    const ticket = tRes.rows[0]!;

    let attachmentKey: string | null = null;
    let attachmentName: string | null = null;
    if (file) {
      const key = `support/${orgId}/ticket-${ticket.id as string}-${Date.now()}`;
      const up = await this.storage.uploadPrivateKycDocument(key, file.buffer);
      attachmentKey = up.storageKey;
      attachmentName = file.originalname;
    }

    await this.pool.query(
      `INSERT INTO sika.support_ticket_messages
         (ticket_id, sender_type, sender_user_id, body, attachment_key, attachment_name)
       VALUES ($1, 'merchant', $2, $3, $4, $5)`,
      [ticket.id, userId, input.description.trim(), attachmentKey, attachmentName],
    );

    return ticket;
  }

  async replyTicket(
    orgId: string,
    ticketId: string,
    userId: string,
    body: string,
    file?: { buffer: Buffer; originalname: string; mimetype: string },
  ) {
    if (!body?.trim()) throw new BadRequestException('Reply message is required');
    const tRes = await this.pool.query(
      `SELECT id FROM sika.support_tickets WHERE id = $1 AND organization_id = $2`,
      [ticketId, orgId],
    );
    if (tRes.rowCount === 0) throw new NotFoundException('Ticket not found');

    let attachmentKey: string | null = null;
    let attachmentName: string | null = null;
    if (file) {
      const key = `support/${orgId}/ticket-${ticketId}-${Date.now()}`;
      const up = await this.storage.uploadPrivateKycDocument(key, file.buffer);
      attachmentKey = up.storageKey;
      attachmentName = file.originalname;
    }

    const msgRes = await this.pool.query(
      `INSERT INTO sika.support_ticket_messages
         (ticket_id, sender_type, sender_user_id, body, attachment_key, attachment_name)
       VALUES ($1, 'merchant', $2, $3, $4, $5)
       RETURNING *`,
      [ticketId, userId, body.trim(), attachmentKey, attachmentName],
    );
    await this.pool.query(
      `UPDATE sika.support_tickets SET updated_at = now(), status = CASE WHEN status = 'waiting_merchant' THEN 'open' ELSE status END WHERE id = $1`,
      [ticketId],
    );
    return msgRes.rows[0];
  }

  async rateTicket(orgId: string, ticketId: string, rating: number, comment?: string) {
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      throw new BadRequestException('Rating must be between 1 and 5');
    }
    const res = await this.pool.query(
      `UPDATE sika.support_tickets
       SET rating = $1, rating_comment = $2, updated_at = now()
       WHERE id = $3 AND organization_id = $4
       RETURNING *`,
      [rating, comment?.trim() || null, ticketId, orgId],
    );
    if (res.rowCount === 0) throw new NotFoundException('Ticket not found');
    return res.rows[0];
  }

  async raiseDisputeWithEvidence(
    orgId: string,
    reference: string,
    userId: string,
    reason: string,
    files: Array<{ buffer: Buffer; originalname: string; mimetype: string }> = [],
  ) {
    if (files.length > 5) {
      throw new BadRequestException('Maximum 5 evidence files allowed per dispute');
    }
    const payRes = await this.pool.query(
      `SELECT id, amount_minor, currency, payer_phone_e164 FROM sika.payments WHERE organization_id = $1 AND reference = $2`,
      [orgId, reference],
    );
    if (payRes.rowCount === 0) throw new NotFoundException('Payment not found');
    const payment = payRes.rows[0]!;

    const evidenceKeys: string[] = [];
    for (const f of files) {
      const key = `disputes/${orgId}/${reference}/${randomUUID()}`;
      const up = await this.storage.uploadPrivateKycDocument(key, f.buffer);
      evidenceKeys.push(up.storageKey);
    }

    const dispRes = await this.pool.query(
      `INSERT INTO sika.disputes
         (payment_id, amount_minor, reason_code, status, evidence)
       VALUES ($1, $2, $3, 'under_review', $4::jsonb)
       RETURNING *`,
      [
        payment.id,
        payment.amount_minor,
        'merchant_evidence_submitted',
        JSON.stringify({
          reason: reason?.trim() || 'Merchant dispute / evidence submission',
          evidenceKey: evidenceKeys[0] ?? null,
          evidenceKeys,
        }),
      ],
    );

    const ticket = await this.createTicket(
      orgId,
      userId,
      {
        category: 'dispute',
        subject: `Dispute evidence for ${reference}`,
        description: reason?.trim() || `Evidence uploaded for payment ${reference}`,
        paymentReference: reference,
        priority: 'high',
      },
    );

    return { dispute: dispRes.rows[0], ticket, evidenceKey: evidenceKeys[0] ?? null, evidenceKeys };
  }

  async getDisputeEvidenceDownloadUrl(orgId: string, reference: string, key: string) {
    if (!key?.trim()) throw new BadRequestException('key is required');
    const res = await this.pool.query(
      `SELECT d.id
       FROM sika.disputes d
       JOIN sika.payments p ON p.id = d.payment_id
       WHERE p.organization_id = $1
         AND p.reference = $2
         AND (d.evidence->>'evidenceKey' = $3 OR (d.evidence->'evidenceKeys') ? $3)
       LIMIT 1`,
      [orgId, reference, key],
    );
    if (res.rowCount === 0) throw new NotFoundException('Dispute evidence not found');
    const url = await this.storage.getSignedViewUrl(key, 300); // 5-minute expiry
    return { url, expiresInSeconds: 300 };
  }

  /**
   * Simpler merchant-facing Integration Health widget (Step 11E).
   */
  async getMerchantIntegrationHealth(orgId: string, livemode: boolean) {
    const [whRes, apiErrRes, expDocsRes] = await Promise.all([
      this.pool.query<{ failed_24h: number; gave_up_7d: number }>(
        `SELECT
           COUNT(*) FILTER (WHERE wd.status = 'failed' AND wd.created_at >= now() - interval '24 hours')::int AS failed_24h,
           COUNT(*) FILTER (WHERE wd.status = 'gave_up' AND wd.created_at >= now() - interval '7 days')::int AS gave_up_7d
         FROM sika.webhook_deliveries wd
         JOIN sika.webhook_endpoints we ON we.id = wd.endpoint_id
         WHERE we.organization_id = $1 AND we.livemode = $2`,
        [orgId, livemode],
      ),
      this.pool.query<{ error_count_24h: number }>(
        `SELECT COUNT(*)::int AS error_count_24h
         FROM sika.api_request_logs
         WHERE organization_id = $1 AND status_code >= 400 AND created_at >= now() - interval '24 hours'`,
        [orgId],
      ),
      this.pool.query<{ id: string; doc_type: string; expires_at: string }>(
        `SELECT id, doc_type, expires_at
         FROM sika.kyc_documents
         WHERE organization_id = $1
           AND status = 'approved'
           AND expires_at IS NOT NULL
           AND expires_at <= now() + interval '30 days'`,
        [orgId],
      ),
    ]);

    const webhookFailures24h = whRes.rows[0]?.failed_24h ?? 0;
    const webhookGaveUp7d = whRes.rows[0]?.gave_up_7d ?? 0;
    const apiErrors24h = apiErrRes.rows[0]?.error_count_24h ?? 0;
    const expiringDocs = expDocsRes.rows;

    const issues: Array<{ code: string; severity: 'warning' | 'error'; title: string; fixHref: string }> = [];
    if (webhookFailures24h > 0 || webhookGaveUp7d > 0) {
      issues.push({
        code: 'webhook_failures',
        severity: webhookGaveUp7d > 0 ? 'error' : 'warning',
        title: `${webhookFailures24h} failed webhook deliveries in 24h (${webhookGaveUp7d} gave up in 7d)`,
        fixHref: '/dashboard/developers',
      });
    }
    if (apiErrors24h > 5) {
      issues.push({
        code: 'api_errors',
        severity: 'warning',
        title: `${apiErrors24h} API 4xx/5xx responses in the last 24 hours`,
        fixHref: '/dashboard/developers',
      });
    }
    if (expiringDocs.length > 0) {
      issues.push({
        code: 'expiring_docs',
        severity: 'warning',
        title: `${expiringDocs.length} KYC document(s) expiring within 30 days`,
        fixHref: '/dashboard/activate',
      });
    }

    return {
      healthy: issues.length === 0,
      webhookFailures24h,
      webhookGaveUp7d,
      apiErrors24h,
      expiringDocsCount: expiringDocs.length,
      issues,
    };
  }
}
