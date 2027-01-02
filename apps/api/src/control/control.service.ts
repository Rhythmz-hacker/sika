import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type pg from 'pg';
import { LedgerService, withTransaction } from '@sika/ledger';
import { normalizeGhanaPhone } from '@sika/shared';
import { PG_POOL } from '../database/database.module.js';
import { getChecklistForBusiness } from '../organizations/go-live.js';
import { StorageService } from '../storage/storage.service.js';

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
export class ControlService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  async globalSearch(query: string, platformRole: string) {
    const q = query.trim();
    if (!q) {
      return { payments: [], organizations: [], users: [], customers: [] };
    }
    const like = `%${q}%`;
    const maskPii = platformRole === 'support';
    let normalizedPhone: string | null = null;
    try {
      normalizedPhone = normalizeGhanaPhone(q);
    } catch {
      normalizedPhone = null;
    }
    const phonePattern = normalizedPhone ? `%${normalizedPhone}%` : like;

    const [payRes, orgRes, userRes, custRes] = await Promise.all([
      this.pool.query(
        `SELECT p.id, p.reference, p.amount_minor, p.currency, p.rail, p.status, p.livemode,
                p.merchant_reference, p.created_at, o.display_name AS merchant_name
         FROM sika.payments p
         JOIN sika.organizations o ON o.id = p.organization_id
         WHERE p.reference ILIKE $1 OR p.merchant_reference ILIKE $1
         ORDER BY p.created_at DESC
         LIMIT 10`,
        [like],
      ),
      this.pool.query(
        `SELECT id, public_id, type, display_name, legal_name, status, risk_tier, created_at
         FROM sika.organizations
         WHERE public_id ILIKE $1 OR display_name ILIKE $1 OR legal_name ILIKE $1
         ORDER BY created_at DESC
         LIMIT 10`,
        [like],
      ),
      this.pool.query(
        `SELECT id, full_name, email, phone_e164, platform_role, status, created_at
         FROM sika.users
         WHERE full_name ILIKE $1 OR email::text ILIKE $1 OR phone_e164 ILIKE $2
         ORDER BY created_at DESC
         LIMIT 10`,
        [like, phonePattern],
      ),
      this.pool.query(
        `SELECT p.payer_phone_e164 AS phone_e164,
                COUNT(*)::int AS payment_count,
                MAX(p.created_at) AS last_seen_at,
                (SELECT w.id FROM sika.wallets w JOIN sika.users u ON u.id = w.user_id WHERE u.phone_e164 = p.payer_phone_e164 LIMIT 1) AS wallet_id
         FROM sika.payments p
         WHERE p.payer_phone_e164 IS NOT NULL AND p.payer_phone_e164 ILIKE $1
         GROUP BY p.payer_phone_e164
         ORDER BY MAX(p.created_at) DESC
         LIMIT 10`,
        [phonePattern],
      ),
    ]);

    return {
      payments: payRes.rows,
      organizations: orgRes.rows,
      users: userRes.rows.map((u) => ({
        id: u.id,
        full_name: u.full_name,
        email: maskPii ? maskEmail(u.email as string | null) : u.email,
        phone_e164: maskPii ? maskPhone(u.phone_e164 as string | null) : u.phone_e164,
        platform_role: u.platform_role,
        status: u.status,
        created_at: u.created_at,
      })),
      customers: custRes.rows.map((c) => ({
        phone_e164: c.phone_e164,
        masked_phone: maskPhone(c.phone_e164 as string),
        payment_count: c.payment_count,
        wallet_id: c.wallet_id ?? null,
        last_seen_at: c.last_seen_at,
      })),
    };
  }

  async getHome(days: 7 | 30 | 90) {
    const [
      headlineRes,
      orgsCountRes,
      walletCountRes,
      heldFundsRes,
      moneyInOutRes,
      networkMixRes,
      successByNetworkRes,
      topMerchantsRes,
      busiestHoursRes,
      attentionRes,
      providerHealthRes,
    ] = await Promise.all([
      this.pool.query(
        `SELECT
           COALESCE(SUM(amount_minor) FILTER (WHERE status = 'succeeded'), 0)::text AS gmv_minor,
           COALESCE(SUM(fee_minor) FILTER (WHERE status = 'succeeded'), 0)::text AS revenue_minor,
           COUNT(*)::int AS total_attempts,
           COUNT(*) FILTER (WHERE status = 'succeeded')::int AS total_succeeded
         FROM sika.payments
         WHERE livemode = true
           AND created_at >= (date_trunc('day', now() AT TIME ZONE 'Africa/Accra') - make_interval(days => $1 - 1)) AT TIME ZONE 'Africa/Accra'`,
        [days],
      ),
      this.pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE type = 'merchant' AND status = 'live')::int AS active_merchants,
           COUNT(*) FILTER (WHERE type = 'merchant' AND created_at >= now() - make_interval(days => $1))::int AS new_merchants
         FROM sika.organizations`,
        [days],
      ),
      this.pool.query(`SELECT COUNT(*)::int AS wallet_users FROM sika.wallets`),
      this.pool.query(
        `SELECT COALESCE(SUM(lb.balance_minor), 0)::text AS held_minor
         FROM sika.ledger_balances lb
         JOIN sika.ledger_accounts la ON la.id = lb.account_id
         WHERE la.livemode = true AND la.owner_type IN ('organization', 'wallet')`,
      ),
      this.pool.query(
        `WITH d AS (
           SELECT generate_series(
             (now() AT TIME ZONE 'Africa/Accra')::date - ($1 - 1),
             (now() AT TIME ZONE 'Africa/Accra')::date,
             interval '1 day'
           )::date AS day
         ),
         pay AS (
           SELECT (created_at AT TIME ZONE 'Africa/Accra')::date AS day,
                  COALESCE(SUM(amount_minor) FILTER (WHERE status = 'succeeded'), 0)::bigint AS in_minor,
                  COALESCE(SUM(fee_minor) FILTER (WHERE status = 'succeeded'), 0)::bigint AS rev_minor
           FROM sika.payments
           WHERE livemode = true
           GROUP BY 1
         ),
         po AS (
           SELECT (created_at AT TIME ZONE 'Africa/Accra')::date AS day,
                  COALESCE(SUM(amount_minor), 0)::bigint AS out_minor
           FROM sika.payouts
           WHERE status = 'paid'
           GROUP BY 1
         )
         SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
                COALESCE(pay.in_minor, 0)::text AS money_in_minor,
                COALESCE(po.out_minor, 0)::text AS money_out_minor,
                COALESCE(pay.rev_minor, 0)::text AS revenue_minor
         FROM d
         LEFT JOIN pay ON pay.day = d.day
         LEFT JOIN po ON po.day = d.day
         ORDER BY d.day ASC`,
        [days],
      ),
      this.pool.query(
        `SELECT
           CASE WHEN rail IN ('card_visa', 'card_mastercard') THEN 'cards' ELSE rail::text END AS bucket,
           COUNT(*)::int AS count,
           COALESCE(SUM(amount_minor) FILTER (WHERE status = 'succeeded'), 0)::text AS volume_minor
         FROM sika.payments
         WHERE livemode = true
           AND created_at >= (date_trunc('day', now() AT TIME ZONE 'Africa/Accra') - make_interval(days => $1 - 1)) AT TIME ZONE 'Africa/Accra'
         GROUP BY 1`,
        [days],
      ),
      this.pool.query(
        `SELECT
           to_char((created_at AT TIME ZONE 'Africa/Accra')::date, 'YYYY-MM-DD') AS day,
           CASE WHEN rail IN ('card_visa', 'card_mastercard') THEN 'cards' ELSE rail::text END AS bucket,
           COALESCE(ROUND(100.0 * COUNT(*) FILTER (WHERE status = 'succeeded') / NULLIF(COUNT(*), 0), 1), 0)::float AS rate_pct
         FROM sika.payments
         WHERE livemode = true
           AND created_at >= (date_trunc('day', now() AT TIME ZONE 'Africa/Accra') - make_interval(days => $1 - 1)) AT TIME ZONE 'Africa/Accra'
         GROUP BY 1, 2
         ORDER BY 1 ASC`,
        [days],
      ),
      this.pool.query(
        `SELECT o.id, o.display_name, o.public_id,
                COALESCE(SUM(p.amount_minor) FILTER (WHERE p.status = 'succeeded'), 0)::text AS volume_minor,
                COUNT(p.id)::int AS count
         FROM sika.organizations o
         LEFT JOIN sika.payments p ON p.organization_id = o.id AND p.livemode = true
           AND p.created_at >= (date_trunc('day', now() AT TIME ZONE 'Africa/Accra') - make_interval(days => $1 - 1)) AT TIME ZONE 'Africa/Accra'
         WHERE o.type = 'merchant'
         GROUP BY o.id
         ORDER BY COALESCE(SUM(p.amount_minor) FILTER (WHERE p.status = 'succeeded'), 0) DESC
         LIMIT 10`,
        [days],
      ),
      this.pool.query(
        `WITH hrs AS (SELECT generate_series(0, 23) AS h),
         agg AS (
           SELECT EXTRACT(HOUR FROM (created_at AT TIME ZONE 'Africa/Accra'))::int AS h,
                  COUNT(*)::int AS count
           FROM sika.payments
           WHERE livemode = true
             AND created_at >= (date_trunc('day', now() AT TIME ZONE 'Africa/Accra') - make_interval(days => $1 - 1)) AT TIME ZONE 'Africa/Accra'
           GROUP BY 1
         )
         SELECT hrs.h AS hour, COALESCE(agg.count, 0)::int AS count
         FROM hrs LEFT JOIN agg ON agg.h = hrs.h ORDER BY hrs.h ASC`,
        [days],
      ),
      this.pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM sika.organizations WHERE status = 'in_review') AS kyc_waiting,
           (SELECT COUNT(*)::int FROM sika.review_cases WHERE status = 'open') AS fraud_open,
           (SELECT COUNT(*)::int FROM sika.payouts WHERE status = 'pending') AS payouts_pending,
           (SELECT COUNT(*)::int FROM sika.reconciliation_items WHERE resolution = 'none' AND match <> 'matched') AS recon_exceptions,
           (SELECT COUNT(*)::int FROM sika.webhook_deliveries WHERE status IN ('failed', 'gave_up')) AS failed_webhooks,
           (SELECT COALESCE((SELECT difference_minor = 0 FROM sika.pool_balance_snapshots ORDER BY taken_at DESC LIMIT 1), true)) AS pool_balanced,
           (SELECT COUNT(DISTINCT u.id)::int FROM sika.users u LEFT JOIN sika.staff_roles sr ON sr.user_id = u.id WHERE u.status = 'active' AND (u.platform_role = 'super_admin' OR sr.role = 'super_admin')) AS active_super_admins`,
      ),
      this.pool.query(
        `SELECT id, code, name, CASE WHEN active THEN 'healthy' ELSE 'disabled' END AS circuit_state, created_at AS updated_at
         FROM sika.providers ORDER BY name ASC`,
      ),
    ]);

    const h = headlineRes.rows[0]!;
    const totalAttempts = Number(h.total_attempts);
    const totalSucceeded = Number(h.total_succeeded);
    const successRatePct =
      totalAttempts > 0 ? Math.round((totalSucceeded / totalAttempts) * 1000) / 10 : 100;

    return {
      days,
      headline: {
        gmvMinor: h.gmv_minor as string,
        revenueMinor: h.revenue_minor as string,
        paymentCount: totalAttempts,
        successRatePct,
        activeMerchants: orgsCountRes.rows[0]!.active_merchants as number,
        newMerchants: orgsCountRes.rows[0]!.new_merchants as number,
        walletUsers: walletCountRes.rows[0]!.wallet_users as number,
        customerFundsHeldMinor: heldFundsRes.rows[0]!.held_minor as string,
      },
      charts: {
        moneyInOut: moneyInOutRes.rows,
        networkMix: networkMixRes.rows,
        successByNetwork: successByNetworkRes.rows,
        topMerchants: topMerchantsRes.rows,
        busiestHours: busiestHoursRes.rows,
      },
      needsAttention: attentionRes.rows[0],
      providers: providerHealthRes.rows,
    };
  }

  async listMerchants(status?: string) {
    const params: unknown[] = [];
    let where = `WHERE o.type IN ('merchant', 'reseller')`;
    if (status) {
      params.push(status);
      where += ` AND o.status = $1::sika.org_status`;
    }
    const res = await this.pool.query(
      `SELECT o.id, o.public_id, o.type, o.display_name, o.legal_name, o.status, o.risk_tier,
              o.created_at, o.went_live_at,
              bp.business_tier, bp.business_type, bp.kyc_status, bp.name_match_flagged, bp.duplicate_flagged,
              COALESCE(SUM(p.amount_minor) FILTER (WHERE p.status = 'succeeded' AND p.livemode = true), 0)::text AS live_volume_minor,
              MAX(p.created_at) AS last_payment_at,
              (SELECT COUNT(*)::int FROM sika.developer_merchant_links dml WHERE dml.merchant_org_id = o.id AND dml.status <> 'revoked') AS developer_count
       FROM sika.organizations o
       LEFT JOIN sika.business_profiles bp ON bp.organization_id = o.id
       LEFT JOIN sika.payments p ON p.organization_id = o.id
       ${where}
       GROUP BY o.id, bp.organization_id
       ORDER BY o.created_at DESC
       LIMIT 100`,
      params,
    );
    return res.rows;
  }

  async getMerchantProfile(orgId: string, platformRole: string) {
    const orgRes = await this.pool.query(`SELECT * FROM sika.organizations WHERE id = $1`, [orgId]);
    if (orgRes.rowCount === 0) throw new NotFoundException('Organization not found');
    const org = orgRes.rows[0]!;
    const maskPii = platformRole === 'support';

    const [bpRes, docsRes, membersRes, devLinksRes, saRes, paymentsRes, auditRes] =
      await Promise.all([
        this.pool.query(`SELECT * FROM sika.business_profiles WHERE organization_id = $1`, [orgId]),
        this.pool.query(
          `SELECT id, doc_type, storage_key, sha256, status, rejection_reason, requested_more_note, expires_at, uploaded_at, reviewed_at
           FROM sika.kyc_documents WHERE organization_id = $1 ORDER BY uploaded_at DESC`,
          [orgId],
        ),
        this.pool.query(
          `SELECT om.role, om.joined_at, u.id AS user_id, u.full_name, u.email, u.phone_e164
           FROM sika.organization_members om
           JOIN sika.users u ON u.id = om.user_id
           WHERE om.organization_id = $1 AND om.removed_at IS NULL`,
          [orgId],
        ),
        this.pool.query(
          `SELECT dml.*, d.display_name AS developer_org_name, d.public_id AS developer_public_id
           FROM sika.developer_merchant_links dml
           JOIN sika.organizations d ON d.id = dml.developer_org_id
           WHERE dml.merchant_org_id = $1`,
          [orgId],
        ),
        this.pool.query(
          `SELECT id, kind, bank_code, rail, account_last4, resolved_name, is_default, created_at
           FROM sika.settlement_accounts WHERE organization_id = $1 AND disabled_at IS NULL`,
          [orgId],
        ),
        this.pool.query(
          `SELECT id, reference, amount_minor, currency, rail, status, livemode, created_at
           FROM sika.payments WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 20`,
          [orgId],
        ),
        this.pool.query(
          `SELECT id, actor_type, actor_id, action, entity_type, before, after, created_at
           FROM sika.audit_logs WHERE organization_id = $1 OR entity_id = $1
           ORDER BY created_at DESC LIMIT 30`,
          [orgId],
        ),
      ]);

    const docsWithUrls = await Promise.all(
      docsRes.rows.map(async (d) => ({
        ...d,
        signedUrl: await this.storage.getSignedViewUrl(d.storage_key as string, 300),
      })),
    );

    return {
      organization: org,
      businessProfile: bpRes.rows[0] ?? null,
      documents: docsWithUrls,
      team: membersRes.rows.map((m) => ({
        ...m,
        email: maskPii ? maskEmail(m.email as string | null) : m.email,
        phone_e164: maskPii ? maskPhone(m.phone_e164 as string | null) : m.phone_e164,
      })),
      connectedDevelopers: devLinksRes.rows,
      settlementAccounts: saRes.rows,
      recentPayments: paymentsRes.rows,
      auditLogs: auditRes.rows,
    };
  }

  async getKycQueue(statusFilter?: string) {
    const filter = statusFilter ?? 'in_review';
    const res = await this.pool.query(
      `SELECT o.id, o.public_id, o.type, o.display_name, o.legal_name, o.status AS org_status,
              o.created_at, bp.business_tier, bp.business_type, bp.kyc_status,
              bp.name_match_flagged, bp.duplicate_flagged, bp.flag_notes, bp.updated_at AS submitted_at,
              EXTRACT(EPOCH FROM (now() - bp.updated_at))::int AS waiting_seconds
       FROM sika.organizations o
       JOIN sika.business_profiles bp ON bp.organization_id = o.id
       WHERE bp.kyc_status = $1::sika.kyc_status
       ORDER BY bp.updated_at ASC`,
      [filter],
    );
    return res.rows;
  }

  async decideKycDocument(
    docId: string,
    reviewerUserId: string,
    input: { decision: 'approved' | 'rejected' | 'request_more'; reason?: string },
  ) {
    if (!['approved', 'rejected', 'request_more'].includes(input.decision)) {
      throw new BadRequestException('decision must be approved, rejected, or request_more');
    }
    if ((input.decision === 'rejected' || input.decision === 'request_more') && !input.reason?.trim()) {
      throw new BadRequestException('reason is required when rejecting or requesting more info');
    }

    const nextStatus = input.decision === 'request_more' ? 'rejected' : input.decision;

    return withTransaction(this.pool, async (client) => {
      const docRes = await client.query(
        `SELECT * FROM sika.kyc_documents WHERE id = $1 FOR UPDATE`,
        [docId],
      );
      if (docRes.rowCount === 0) throw new NotFoundException('KYC document not found');
      const doc = docRes.rows[0]!;

      await client.query(
        `UPDATE sika.kyc_documents
         SET status = $1::sika.kyc_status,
             reviewed_by = $2,
             reviewed_at = now(),
             rejection_reason = $3,
             requested_more_note = $4
         WHERE id = $5`,
        [
          nextStatus,
          reviewerUserId,
          input.decision === 'rejected' ? input.reason!.trim() : null,
          input.decision === 'request_more' ? input.reason!.trim() : null,
          docId,
        ],
      );

      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, organization_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, $2, 'control.kyc_document_decided', 'kyc_document', $3, $4::jsonb, $5::jsonb)`,
        [
          reviewerUserId,
          doc.organization_id,
          docId,
          JSON.stringify({ status: doc.status }),
          JSON.stringify({ status: nextStatus, decision: input.decision, reason: input.reason ?? null }),
        ],
      );

      return { id: docId, status: nextStatus, decision: input.decision };
    });
  }

  async decideOrganizationKyc(
    orgId: string,
    reviewerUserId: string,
    input: { decision: 'approved' | 'rejected'; notes?: string },
  ) {
    if (!['approved', 'rejected'].includes(input.decision)) {
      throw new BadRequestException('decision must be approved or rejected');
    }
    if (input.decision === 'rejected' && !input.notes?.trim()) {
      throw new BadRequestException('notes/reason is required when rejecting KYC');
    }

    return withTransaction(this.pool, async (client) => {
      const orgRes = await client.query(`SELECT * FROM sika.organizations WHERE id = $1 FOR UPDATE`, [
        orgId,
      ]);
      if (orgRes.rowCount === 0) throw new NotFoundException('Organization not found');
      const org = orgRes.rows[0]!;
      if (org.type === 'developer') {
        throw new BadRequestException('Developer organizations cannot be approved to live directly');
      }

      const bpRes = await client.query(
        `SELECT kyc_status, business_tier, business_type FROM sika.business_profiles WHERE organization_id = $1 FOR UPDATE`,
        [orgId],
      );
      if (bpRes.rowCount === 0) throw new BadRequestException('Organization has no business profile');
      const bp = bpRes.rows[0]!;

      if (input.decision === 'approved') {
        const checklist = getChecklistForBusiness(
          org.type as string,
          bp.business_tier as string,
          bp.business_type as string,
        );
        const docsRes = await client.query(
          `SELECT DISTINCT ON (doc_type) doc_type, status
           FROM sika.kyc_documents
           WHERE organization_id = $1
           ORDER BY doc_type, uploaded_at DESC`,
          [orgId],
        );
        const statusByType = new Map(docsRes.rows.map((d) => [d.doc_type as string, d.status as string]));
        const unapproved = checklist
          .filter((item) => item.required && statusByType.get(item.docType) !== 'approved')
          .map((item) => item.docType);
        if (unapproved.length > 0) {
          throw new BadRequestException(
            `All required KYC documents must be approved before going live: ${unapproved.join(', ')}`,
          );
        }
      }

      const nextOrgStatus = input.decision === 'approved' ? 'live' : 'test_only';

      await client.query(
        `UPDATE sika.business_profiles
         SET kyc_status = $1::sika.kyc_status,
             kyc_reviewed_by = $2,
             kyc_reviewed_at = now(),
             kyc_notes = $3
         WHERE organization_id = $4`,
        [input.decision, reviewerUserId, input.notes ?? null, orgId],
      );

      await client.query(
        `UPDATE sika.organizations
         SET status = $1::sika.org_status,
             went_live_at = CASE WHEN $1 = 'live' THEN COALESCE(went_live_at, now()) ELSE went_live_at END
         WHERE id = $2`,
        [nextOrgStatus, orgId],
      );

      if (input.decision === 'approved') {
        for (const purpose of ['available', 'pending', 'reserve'] as const) {
          await this.ledger.ensureAccount(client, {
            ownerType: 'organization',
            ownerId: orgId,
            purpose,
            currency: 'GHS',
            livemode: true,
            normalBalance: 'credit',
            allowNegative: false,
            name: `${org.display_name as string} (live ${purpose})`,
          });
        }
        await client.query(
          `UPDATE sika.developer_merchant_links
           SET status = 'pending_tech_review', updated_at = now()
           WHERE merchant_org_id = $1 AND status IN ('invited', 'pending_kyc')`,
          [orgId],
        );
      }

      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, organization_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, $2, 'control.kyc_decision', 'organization', $2, $3::jsonb, $4::jsonb)`,
        [
          reviewerUserId,
          orgId,
          JSON.stringify({ status: org.status }),
          JSON.stringify({ status: nextOrgStatus, decision: input.decision, notes: input.notes ?? null }),
        ],
      );

      return { organizationId: orgId, status: nextOrgStatus, kycStatus: input.decision };
    });
  }

  async updateMerchantStatus(
    orgId: string,
    staffUserId: string,
    input: { status: 'live' | 'restricted' | 'suspended'; reason: string },
  ) {
    if (!['live', 'restricted', 'suspended'].includes(input.status)) {
      throw new BadRequestException('Invalid status');
    }
    if (!input.reason?.trim()) {
      throw new BadRequestException('reason is required');
    }

    return withTransaction(this.pool, async (client) => {
      const orgRes = await client.query(`SELECT status FROM sika.organizations WHERE id = $1 FOR UPDATE`, [orgId]);
      if (orgRes.rowCount === 0) throw new NotFoundException('Organization not found');
      const prevStatus = orgRes.rows[0]!.status as string;

      await client.query(`UPDATE sika.organizations SET status = $1::sika.org_status WHERE id = $2`, [
        input.status,
        orgId,
      ]);

      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, organization_id, action, entity_type, entity_id, before, after)
         VALUES ('user', $1, $2, 'control.org_status_changed', 'organization', $2, $3::jsonb, $4::jsonb)`,
        [
          staffUserId,
          orgId,
          JSON.stringify({ status: prevStatus }),
          JSON.stringify({ status: input.status, reason: input.reason.trim() }),
        ],
      );

      return { organizationId: orgId, status: input.status };
    });
  }

  async listDevelopersAndPartners() {
    const [devsRes, partnersRes, linksRes] = await Promise.all([
      this.pool.query(
        `SELECT o.id, o.public_id, o.display_name, o.status, o.created_at,
                (SELECT COUNT(*)::int FROM sika.developer_merchant_links dml WHERE dml.developer_org_id = o.id) AS connected_businesses
         FROM sika.organizations o
         WHERE o.type = 'developer'
         ORDER BY o.created_at DESC`,
      ),
      this.pool.query(
        `SELECT o.id, o.public_id, o.display_name, o.legal_name, o.status, o.created_at,
                bp.kyc_status, bp.partner_submerchant_kyc_policy,
                (SELECT COUNT(*)::int FROM sika.organizations sub WHERE sub.parent_org_id = o.id) AS submerchant_count
         FROM sika.organizations o
         LEFT JOIN sika.business_profiles bp ON bp.organization_id = o.id
         WHERE o.type = 'reseller'
         ORDER BY o.created_at DESC`,
      ),
      this.pool.query(
        `SELECT dml.id, dml.status, dml.invited_owner_email, dml.invited_owner_phone,
                dml.tech_reviewed_at, dml.tech_review_notes, dml.created_at,
                dev.id AS developer_org_id, dev.display_name AS developer_name, dev.public_id AS developer_public_id,
                m.id AS merchant_org_id, m.display_name AS merchant_name, m.public_id AS merchant_public_id,
                m.status AS merchant_status, bp.kyc_status AS merchant_kyc_status
         FROM sika.developer_merchant_links dml
         JOIN sika.organizations dev ON dev.id = dml.developer_org_id
         JOIN sika.organizations m ON m.id = dml.merchant_org_id
         LEFT JOIN sika.business_profiles bp ON bp.organization_id = m.id
         ORDER BY dml.created_at DESC`,
      ),
    ]);

    return {
      developers: devsRes.rows,
      partners: partnersRes.rows,
      goLiveRequests: linksRes.rows,
    };
  }

  async decideDeveloperTechCheck(
    linkId: string,
    staffUserId: string,
    input: { decision: 'active' | 'revoked'; notes?: string },
  ) {
    if (!['active', 'revoked'].includes(input.decision)) {
      throw new BadRequestException('decision must be active or revoked');
    }
    return withTransaction(this.pool, async (client) => {
      const linkRes = await client.query(
        `SELECT dml.*, m.status AS merchant_status
         FROM sika.developer_merchant_links dml
         JOIN sika.organizations m ON m.id = dml.merchant_org_id
         WHERE dml.id = $1 FOR UPDATE`,
        [linkId],
      );
      if (linkRes.rowCount === 0) throw new NotFoundException('Go-live request not found');
      const link = linkRes.rows[0]!;

      if (input.decision === 'active' && link.merchant_status !== 'live') {
        throw new BadRequestException('Connected merchant business must be live before activating developer access');
      }

      await client.query(
        `UPDATE sika.developer_merchant_links
         SET status = $1, tech_reviewed_by = $2, tech_reviewed_at = now(), tech_review_notes = $3, updated_at = now()
         WHERE id = $4`,
        [input.decision, staffUserId, input.notes ?? null, linkId],
      );

      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, organization_id, action, entity_type, entity_id, after)
         VALUES ('user', $1, $2, 'control.developer_tech_decision', 'developer_merchant_link', $3, $4::jsonb)`,
        [
          staffUserId,
          link.merchant_org_id,
          linkId,
          JSON.stringify({ decision: input.decision, notes: input.notes ?? null }),
        ],
      );

      return { id: linkId, status: input.decision };
    });
  }

  async inviteStaff(
    superAdminUserId: string,
    input: {
      fullName: string;
      email: string;
      phone: string;
      role: 'support' | 'risk_analyst' | 'finance' | 'ops_admin' | 'super_admin';
    },
  ) {
    const email = input.email.trim().toLowerCase();
    const phone = normalizeGhanaPhone(input.phone);
    if (!['support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin'].includes(input.role)) {
      throw new BadRequestException('Invalid staff role');
    }

    return withTransaction(this.pool, async (client) => {
      const existing = await client.query(
        `SELECT id, platform_role FROM sika.users WHERE email = $1 OR phone_e164 = $2 LIMIT 1`,
        [email, phone],
      );
      let userId: string;
      if ((existing.rowCount ?? 0) > 0) {
        userId = existing.rows[0]!.id as string;
        await client.query(`UPDATE sika.users SET platform_role = $1 WHERE id = $2`, [
          input.role,
          userId,
        ]);
      } else {
        const ins = await client.query(
          `INSERT INTO sika.users (full_name, email, phone_e164, platform_role)
           VALUES ($1, $2, $3, $4)
           RETURNING id`,
          [input.fullName.trim(), email, phone, input.role],
        );
        userId = ins.rows[0]!.id as string;
      }

      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
         VALUES ('user', $1, 'control.staff_invited', 'user', $2, $3::jsonb)`,
        [superAdminUserId, userId, JSON.stringify({ email, phone, role: input.role })],
      );

      return { userId, email, phone, role: input.role };
    });
  }

  async sendExpiringDocumentReminders() {
    return withTransaction(this.pool, async (client) => {
      const res = await client.query(
        `SELECT kd.id, kd.organization_id, kd.doc_type, kd.expires_at,
                o.display_name, o.support_email, o.support_phone
         FROM sika.kyc_documents kd
         JOIN sika.organizations o ON o.id = kd.organization_id
         WHERE kd.status = 'approved'
           AND kd.expires_at IS NOT NULL
           AND kd.expires_at <= now() + interval '30 days'
           AND kd.expiry_reminded_at IS NULL
         FOR UPDATE OF kd`,
      );

      for (const row of res.rows) {
        const recipient = (row.support_email as string | null) ?? (row.support_phone as string | null) ?? row.organization_id;
        const channel = row.support_email ? 'email' : 'sms';
        await client.query(
          `INSERT INTO sika.notifications (organization_id, channel, destination, template, variables, status)
           VALUES ($1, $2::sika.notify_channel, $3, 'kyc_document_expiring', $4::jsonb, 'queued')`,
          [
            row.organization_id,
            channel,
            recipient,
            JSON.stringify({
              docType: row.doc_type,
              displayName: row.display_name,
              expiresAt: new Date(row.expires_at as string).toISOString().slice(0, 10),
            }),
          ],
        );
        await client.query(
          `UPDATE sika.kyc_documents SET expiry_reminded_at = now() WHERE id = $1`,
          [row.id],
        );
      }

      return {
        remindedCount: res.rowCount ?? 0,
        documentIds: res.rows.map((r) => r.id as string),
      };
    });
  }
}
