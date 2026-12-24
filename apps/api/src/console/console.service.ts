import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type pg from 'pg';
import { LedgerService, withTransaction } from '@sika/ledger';
import { generateOrgPublicId, normalizeGhanaPhone } from '@sika/shared';
import { loadConfig } from '../config.js';
import { PG_POOL } from '../database/database.module.js';

@Injectable()
export class ConsoleService {
  private readonly config = loadConfig();

  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  private async assertOrgMember(userId: string, orgId: string) {
    const res = await this.pool.query(
      `SELECT o.*, om.role
       FROM sika.organizations o
       JOIN sika.organization_members om ON om.organization_id = o.id
       WHERE o.id = $1 AND om.user_id = $2 AND om.removed_at IS NULL`,
      [orgId, userId],
    );
    if (res.rowCount === 0) {
      throw new ForbiddenException('You are not a member of this organization');
    }
    return res.rows[0] as Record<string, unknown>;
  }

  async getOverview(userId: string, orgId?: string) {
    const orgsRes = await this.pool.query(
      `SELECT o.id, o.public_id, o.type, o.display_name, o.status, om.role
       FROM sika.organizations o
       JOIN sika.organization_members om ON om.organization_id = o.id
       WHERE om.user_id = $1 AND om.removed_at IS NULL
         AND (o.type IN ('developer', 'reseller') OR om.role = 'developer')
       ORDER BY o.created_at DESC`,
      [userId],
    );
    const activeOrg =
      (orgId ? orgsRes.rows.find((o) => o.id === orgId) : orgsRes.rows[0]) ?? null;

    if (!activeOrg) {
      return {
        organizations: [],
        activeOrganization: null,
        apps: [],
        connectedBusinesses: [],
        sandboxPayments: [],
        requestLogs: [],
      };
    }

    const activeId = activeOrg.id as string;

    const [appsRes, linksRes, paymentsRes, logsRes] = await Promise.all([
      this.pool.query(
        `SELECT id, name, description, webhook_url, created_at
         FROM sika.developer_apps
         WHERE organization_id = $1
         ORDER BY created_at DESC`,
        [activeId],
      ),
      this.pool.query(
        `SELECT dml.id, dml.status, dml.invited_owner_email, dml.invited_owner_phone,
                dml.tech_reviewed_at, dml.tech_review_notes, dml.created_at,
                m.id AS merchant_org_id, m.public_id AS merchant_public_id,
                m.display_name AS merchant_name, m.status AS merchant_status
         FROM sika.developer_merchant_links dml
         JOIN sika.organizations m ON m.id = dml.merchant_org_id
         WHERE dml.developer_org_id = $1
         ORDER BY dml.created_at DESC`,
        [activeId],
      ),
      this.pool.query(
        `SELECT reference, amount_minor, currency, rail, status, merchant_reference, created_at
         FROM sika.payments
         WHERE organization_id = $1 AND livemode = false
         ORDER BY created_at DESC
         LIMIT 20`,
        [activeId],
      ),
      this.pool.query(
        `SELECT id, method, path, status_code, duration_ms, request_id, created_at
         FROM sika.api_request_logs
         WHERE organization_id = $1
         ORDER BY created_at DESC
         LIMIT 30`,
        [activeId],
      ),
    ]);

    return {
      organizations: orgsRes.rows,
      activeOrganization: activeOrg,
      apps: appsRes.rows,
      connectedBusinesses: linksRes.rows,
      sandboxPayments: paymentsRes.rows,
      requestLogs: logsRes.rows,
    };
  }

  async createApp(
    userId: string,
    orgId: string,
    input: { name: string; description?: string; webhookUrl?: string },
  ) {
    await this.assertOrgMember(userId, orgId);
    if (!input.name?.trim()) {
      throw new BadRequestException('App name is required');
    }
    const res = await this.pool.query(
      `INSERT INTO sika.developer_apps (organization_id, name, description, webhook_url, created_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, organization_id, name, description, webhook_url, created_at`,
      [orgId, input.name.trim(), input.description?.trim() ?? null, input.webhookUrl?.trim() ?? null, userId],
    );
    return res.rows[0];
  }

  async simulateSandboxPayment(
    userId: string,
    input: {
      orgId: string;
      paymentReference: string;
      outcome: 'approve' | 'decline' | 'timeout' | 'late_callback';
    },
  ) {
    await this.assertOrgMember(userId, input.orgId);

    const payRes = await this.pool.query(
      `SELECT id, reference, livemode, amount_minor, currency, status, merchant_reference
       FROM sika.payments
       WHERE organization_id = $1 AND reference = $2`,
      [input.orgId, input.paymentReference],
    );
    if (payRes.rowCount === 0) {
      throw new NotFoundException('Test payment not found');
    }
    const payment = payRes.rows[0]!;
    if (payment.livemode) {
      throw new BadRequestException('Sandbox simulator only works on test-mode payments');
    }

    if (input.outcome === 'timeout') {
      await this.pool.query(
        `UPDATE sika.payments SET status = 'expired', failure_message = 'sandbox_pin_timeout'
         WHERE id = $1 AND status IN ('initiated', 'pending')`,
        [payment.id],
      );
      return { reference: payment.reference, simulated: 'timeout', status: 'expired' };
    }

    const mappedStatus = input.outcome === 'decline' ? 'failed' : 'succeeded';
    const cbBody = JSON.stringify({
      providerReference: payment.merchant_reference ?? payment.reference,
      status: mappedStatus,
      amountMinor: Number(payment.amount_minor),
      currency: payment.currency,
      simulated: true,
    });
    const sig = createHmac('sha256', this.config.sandboxCallbackSecret)
      .update(cbBody)
      .digest('hex');

    await this.pool.query(
      `UPDATE sika.payments
       SET status = $2::sika.payment_status,
           failure_message = CASE WHEN $2 = 'failed' THEN 'sandbox_declined' ELSE NULL END
       WHERE id = $1`,
      [payment.id, mappedStatus],
    );

    return {
      reference: payment.reference,
      simulated: input.outcome,
      status: mappedStatus,
      signature: sig,
    };
  }

  async takeProjectLive(
    developerUserId: string,
    input: {
      developerOrgId: string;
      businessName: string;
      ownerFullName: string;
      ownerEmail: string;
      ownerPhone: string;
    },
  ) {
    const devOrg = await this.assertOrgMember(developerUserId, input.developerOrgId);
    if (devOrg.type !== 'developer') {
      throw new BadRequestException('Only developer accounts can initiate Take this project live');
    }
    if (!input.businessName?.trim() || !input.ownerFullName?.trim() || !input.ownerEmail?.trim()) {
      throw new BadRequestException('businessName, ownerFullName, and ownerEmail are required');
    }
    const ownerEmail = input.ownerEmail.trim().toLowerCase();
    const ownerPhone = normalizeGhanaPhone(input.ownerPhone);

    return withTransaction(this.pool, async (client) => {
      // Find or create invited owner user
      let ownerUserId: string;
      const existingOwner = await client.query(
        `SELECT id FROM sika.users WHERE email = $1 OR phone_e164 = $2 LIMIT 1`,
        [ownerEmail, ownerPhone],
      );
      if ((existingOwner.rowCount ?? 0) > 0) {
        ownerUserId = existingOwner.rows[0]!.id as string;
      } else {
        const insOwner = await client.query(
          `INSERT INTO sika.users (full_name, email, phone_e164)
           VALUES ($1, $2, $3)
           RETURNING id`,
          [input.ownerFullName.trim(), ownerEmail, ownerPhone],
        );
        ownerUserId = insOwner.rows[0]!.id as string;
      }

      // Create merchant org in 'invited' status
      const publicId = generateOrgPublicId();
      const merchRes = await client.query(
        `INSERT INTO sika.organizations (public_id, type, display_name, status, support_email, support_phone)
         VALUES ($1, 'merchant', $2, 'invited', $3, $4)
         RETURNING id, public_id, display_name, status`,
        [publicId, input.businessName.trim(), ownerEmail, ownerPhone],
      );
      const merchant = merchRes.rows[0]!;
      const merchantOrgId = merchant.id as string;

      // Owner gets 'owner' role; developer gets 'developer' role (keys & webhooks only, never balances/payouts/KYC)
      await client.query(
        `INSERT INTO sika.organization_members (organization_id, user_id, role, invited_by)
         VALUES ($1, $2, 'owner', $3)`,
        [merchantOrgId, ownerUserId, developerUserId],
      );
      if (ownerUserId !== developerUserId) {
        await client.query(
          `INSERT INTO sika.organization_members (organization_id, user_id, role, invited_by)
           VALUES ($1, $2, 'developer', $3)`,
          [merchantOrgId, developerUserId, developerUserId],
        );
      }

      for (const purpose of ['available', 'pending', 'reserve'] as const) {
        await this.ledger.ensureAccount(client, {
          ownerType: 'organization',
          ownerId: merchantOrgId,
          purpose,
          currency: 'GHS',
          livemode: false,
          normalBalance: 'credit',
          allowNegative: false,
          name: `${input.businessName.trim()} (test ${purpose})`,
        });
      }

      const linkRes = await client.query(
        `INSERT INTO sika.developer_merchant_links
           (developer_org_id, merchant_org_id, invited_owner_email, invited_owner_phone, status, created_by)
         VALUES ($1, $2, $3, $4, 'invited', $5)
         RETURNING id, status`,
        [input.developerOrgId, merchantOrgId, ownerEmail, ownerPhone, developerUserId],
      );

      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, organization_id, action, entity_type, entity_id, after)
         VALUES ('user', $1, $2, 'developer.take_live_invited', 'organization', $2, $3::jsonb)`,
        [
          developerUserId,
          merchantOrgId,
          JSON.stringify({ developerOrgId: input.developerOrgId, ownerEmail, ownerPhone }),
        ],
      );

      return {
        linkId: linkRes.rows[0]!.id as string,
        linkStatus: linkRes.rows[0]!.status as string,
        merchantOrgId,
        merchantPublicId: merchant.public_id as string,
        merchantStatus: merchant.status as string,
      };
    });
  }
}
