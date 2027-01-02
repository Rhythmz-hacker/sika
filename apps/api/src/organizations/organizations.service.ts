import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { LedgerService, withTransaction } from '@sika/ledger';
import {
  encryptField,
  generateOrgPublicId,
  hashForLookup,
  normalizeGhanaPhone,
  toMinorUnits,
} from '@sika/shared';
import { loadConfig } from '../config.js';
import { PG_POOL } from '../database/database.module.js';
import { detectAllowedKycFileType, StorageService } from '../storage/storage.service.js';
import { ALL_ALLOWED_DOC_TYPES, getChecklistForBusiness } from './go-live.js';

@Injectable()
export class OrganizationsService {
  private readonly config = loadConfig();

  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  async createOrganization(
    userId: string,
    input: {
      type: 'merchant' | 'developer' | 'reseller';
      displayName: string;
      legalName?: string;
      category?: string;
      supportPhone?: string;
      supportEmail?: string;
    },
  ) {
    if (!input.displayName?.trim()) {
      throw new BadRequestException('displayName is required');
    }
    if (!['merchant', 'developer', 'reseller'].includes(input.type)) {
      throw new BadRequestException('Invalid organization type');
    }
    const supportPhone = input.supportPhone ? normalizeGhanaPhone(input.supportPhone) : null;

    return withTransaction(this.pool, async (client) => {
      const publicId = generateOrgPublicId();
      const orgRes = await client.query(
        `INSERT INTO organizations
           (public_id, type, display_name, legal_name, category, support_phone, support_email)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [
          publicId,
          input.type,
          input.displayName.trim(),
          input.legalName?.trim() ?? null,
          input.category ?? null,
          supportPhone,
          input.supportEmail?.trim().toLowerCase() ?? null,
        ],
      );
      const org = orgRes.rows[0]!;
      const orgId = org.id as string;

      await client.query(
        `INSERT INTO organization_members (organization_id, user_id, role)
         VALUES ($1, $2, 'owner')`,
        [orgId, userId],
      );

      // Attach default pricing plan ('Standard')
      await client.query(
        `INSERT INTO organization_pricing (organization_id, plan_id)
         SELECT $1, id FROM pricing_plans WHERE is_default = true LIMIT 1`,
        [orgId],
      );

      // Initialize test-mode ledger accounts (available, pending, reserve)
      for (const purpose of ['available', 'pending', 'reserve'] as const) {
        await this.ledger.ensureAccount(client, {
          ownerType: 'organization',
          ownerId: orgId,
          purpose,
          currency: 'GHS',
          livemode: false,
          normalBalance: 'credit',
          allowNegative: false,
          name: `${org.display_name as string} (test ${purpose})`,
        });
      }

      return this.mapOrg(org);
    });
  }

  async listForUser(userId: string) {
    const res = await this.pool.query(
      `SELECT o.*, om.role AS member_role, bp.kyc_status
       FROM sika.organizations o
       JOIN sika.organization_members om ON om.organization_id = o.id
       LEFT JOIN sika.business_profiles bp ON bp.organization_id = o.id
       WHERE om.user_id = $1 AND om.removed_at IS NULL
       ORDER BY o.created_at DESC`,
      [userId],
    );
    return res.rows.map((r) => ({
      ...this.mapOrg(r),
      memberRole: r.member_role as string,
      kycStatus: (r.kyc_status as string | null) ?? 'not_started',
    }));
  }

  async getOrganization(orgId: string) {
    const orgRes = await this.pool.query(`SELECT * FROM sika.organizations WHERE id = $1`, [orgId]);
    if (orgRes.rowCount === 0) {
      throw new NotFoundException('Organization not found');
    }

    const bpRes = await this.pool.query(
      `SELECT * FROM sika.business_profiles WHERE organization_id = $1`,
      [orgId],
    );
    const saRes = await this.pool.query(
      `SELECT id, kind, bank_code, rail, account_last4, resolved_name, name_verified,
              is_default, payout_frequency, currency, created_at
       FROM sika.settlement_accounts
       WHERE organization_id = $1 AND disabled_at IS NULL
       ORDER BY is_default DESC, created_at DESC`,
      [orgId],
    );
    const docsRes = await this.pool.query(
      `SELECT id, doc_type, sha256, status, rejection_reason, uploaded_at
       FROM sika.kyc_documents
       WHERE organization_id = $1
       ORDER BY uploaded_at DESC`,
      [orgId],
    );

    return {
      ...this.mapOrg(orgRes.rows[0]!),
      businessProfile: bpRes.rowCount ? bpRes.rows[0] : null,
      settlementAccounts: saRes.rows.map((s) => ({
        id: s.id as string,
        kind: s.kind as string,
        bankCode: (s.bank_code as string | null) ?? null,
        rail: (s.rail as string | null) ?? null,
        accountLast4: s.account_last4 as string,
        resolvedName: (s.resolved_name as string | null) ?? null,
        nameVerified: s.name_verified as boolean,
        isDefault: s.is_default as boolean,
        payoutFrequency: s.payout_frequency as string,
        currency: s.currency as string,
      })),
      kycDocuments: docsRes.rows,
    };
  }

  async setUserGhanaCard(userId: string, ghanaCardNumber: string) {
    const normalized = ghanaCardNumber.trim().toUpperCase();
    if (!/^GHA-\d{9}-\d$/.test(normalized)) {
      throw new BadRequestException('Invalid Ghana Card format (expected GHA-XXXXXXXXX-X)');
    }
    const ciphertext = encryptField(normalized, this.config.encryptionKeyHex);
    const hash = hashForLookup(normalized, this.config.hashPepper);

    try {
      await this.pool.query(
        `UPDATE sika.users SET ghana_card_ciphertext = $1, ghana_card_hash = $2 WHERE id = $3`,
        [ciphertext, hash, userId],
      );
    } catch (err: unknown) {
      const pgErr = err as { code?: string };
      if (pgErr?.code === '23505') {
        throw new ConflictException('This Ghana Card is already registered to another user');
      }
      throw err;
    }

    return { saved: true, masked: `GHA-*****${normalized.slice(-6)}` };
  }

  async upsertBusinessProfile(
    orgId: string,
    userId: string,
    input: {
      businessType:
        | 'starter'
        | 'sole_trader'
        | 'partnership'
        | 'limited_company'
        | 'ngo'
        | 'ngo_or_church'
        | 'foreign_company'
        | 'public_body';
      businessTier?: 'starter' | 'registered';
      registrationNumber?: string;
      tin?: string;
      registeredAddress?: string;
      gpsAddress?: string;
      city?: string;
      region?: string;
      websiteUrl?: string;
      expectedMonthlyVolumeMinor?: number | string;
      developerUseCase?: string;
      partnerSubmerchantKycPolicy?: string;
      acceptTermsVersion?: string;
    },
    meta: { ip?: string; userAgent?: string },
  ) {
    if (
      input.businessType !== 'sole_trader' &&
      input.businessType !== 'starter' &&
      !input.registrationNumber?.trim()
    ) {
      throw new BadRequestException('registrationNumber is required for non-sole-trader businesses');
    }

    const tier =
      input.businessTier ?? (input.businessType === 'starter' ? 'starter' : 'registered');

    const expectedVol =
      input.expectedMonthlyVolumeMinor !== undefined
        ? toMinorUnits(input.expectedMonthlyVolumeMinor).toString()
        : null;

    return withTransaction(this.pool, async (client) => {
      const res = await client.query(
        `INSERT INTO business_profiles
           (organization_id, business_type, business_tier, registration_number, tin, registered_address,
            gps_address, city, region, website_url, expected_monthly_volume_minor, developer_use_case,
            partner_submerchant_kyc_policy, kyc_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'pending')
         ON CONFLICT (organization_id) DO UPDATE SET
           business_type = EXCLUDED.business_type,
           business_tier = EXCLUDED.business_tier,
           registration_number = EXCLUDED.registration_number,
           tin = EXCLUDED.tin,
           registered_address = EXCLUDED.registered_address,
           gps_address = EXCLUDED.gps_address,
           city = EXCLUDED.city,
           region = EXCLUDED.region,
           website_url = EXCLUDED.website_url,
           expected_monthly_volume_minor = EXCLUDED.expected_monthly_volume_minor,
           developer_use_case = EXCLUDED.developer_use_case,
           partner_submerchant_kyc_policy = COALESCE(EXCLUDED.partner_submerchant_kyc_policy, business_profiles.partner_submerchant_kyc_policy),
           kyc_status = CASE WHEN business_profiles.kyc_status = 'not_started' THEN 'pending' ELSE business_profiles.kyc_status END
         RETURNING *`,
        [
          orgId,
          input.businessType,
          tier,
          input.registrationNumber?.trim() ?? null,
          input.tin?.trim() ?? null,
          input.registeredAddress?.trim() ?? null,
          input.gpsAddress?.trim() ?? null,
          input.city?.trim() ?? null,
          input.region?.trim() ?? null,
          input.websiteUrl?.trim() ?? null,
          expectedVol,
          input.developerUseCase ?? null,
          input.partnerSubmerchantKycPolicy ?? null,
        ],
      );

      if (input.acceptTermsVersion) {
        await client.query(
          `INSERT INTO terms_acceptances (user_id, organization_id, document, version, ip, user_agent)
           VALUES ($1, $2, 'merchant_terms', $3, $4::inet, $5)`,
          [userId, orgId, input.acceptTermsVersion, meta.ip ?? null, meta.userAgent ?? null],
        );
      }

      return res.rows[0];
    });
  }

  async addSettlementAccount(
    orgId: string,
    input: {
      kind: 'bank' | 'mobile_money';
      bankCode?: string;
      rail?: 'mtn_momo' | 'telecel_cash' | 'at_money';
      accountNumber: string;
      isDefault?: boolean;
      payoutFrequency?: 'daily' | 'weekly' | 'manual';
    },
  ) {
    if (!input.accountNumber?.trim()) {
      throw new BadRequestException('accountNumber is required');
    }

    let cleanNumber = input.accountNumber.trim();
    if (input.kind === 'mobile_money') {
      if (!input.rail || !['mtn_momo', 'telecel_cash', 'at_money'].includes(input.rail)) {
        throw new BadRequestException('rail must be mtn_momo, telecel_cash, or at_money');
      }
      cleanNumber = normalizeGhanaPhone(cleanNumber);
    } else if (input.kind === 'bank') {
      if (!input.bankCode?.trim()) {
        throw new BadRequestException('bankCode is required for bank accounts');
      }
    } else {
      throw new BadRequestException('Invalid settlement account kind');
    }

    const last4 = cleanNumber.slice(-4);
    const ciphertext = encryptField(cleanNumber, this.config.encryptionKeyHex);
    // Sandbox/stub name resolution (real telco/bank lookup wired via ProviderAdapter in Phase 5)
    const resolvedName =
      input.kind === 'mobile_money'
        ? `VERIFIED MOMO (${last4})`
        : `${input.bankCode!.toUpperCase()} ACCOUNT (${last4})`;

    return withTransaction(this.pool, async (client) => {
      if (input.isDefault) {
        await client.query(
          `UPDATE settlement_accounts SET is_default = false
           WHERE organization_id = $1 AND is_default = true AND disabled_at IS NULL`,
          [orgId],
        );
      }

      const res = await client.query(
        `INSERT INTO settlement_accounts
           (organization_id, kind, bank_code, rail, account_number_ciphertext, account_last4,
            resolved_name, name_verified, is_default, payout_frequency, currency)
         VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8, $9, 'GHS')
         RETURNING id, kind, bank_code, rail, account_last4, resolved_name, name_verified, is_default, payout_frequency, currency`,
        [
          orgId,
          input.kind,
          input.kind === 'bank' ? input.bankCode!.trim().toUpperCase() : null,
          input.kind === 'mobile_money' ? input.rail! : null,
          ciphertext,
          last4,
          resolvedName,
          input.isDefault ?? false,
          input.payoutFrequency ?? 'daily',
        ],
      );

      const s = res.rows[0]!;

      // Notify org owner via SMS and email about the 48-hour payout hold on new/changed payout accounts
      const ownerRes = await client.query(
        `SELECT u.id, u.phone_e164, u.email
         FROM organization_members om
         JOIN users u ON u.id = om.user_id
         WHERE om.organization_id = $1 AND om.role = 'owner'
         LIMIT 1`,
        [orgId],
      );
      if (ownerRes.rowCount && ownerRes.rowCount > 0) {
        const owner = ownerRes.rows[0]!;
        const vars = JSON.stringify({
          accountLast4: last4,
          holdHours: 48,
        });
        if (owner.phone_e164) {
          await client.query(
            `INSERT INTO notifications (user_id, organization_id, channel, destination, template, variables, status, sent_at)
             VALUES ($1, $2, 'sms', $3, 'payout_account_changed_48h_hold', $4::jsonb, 'sent', now())`,
            [owner.id, orgId, owner.phone_e164, vars],
          );
        }
        if (owner.email) {
          await client.query(
            `INSERT INTO notifications (user_id, organization_id, channel, destination, template, variables, status, sent_at)
             VALUES ($1, $2, 'email', $3, 'payout_account_changed_48h_hold', $4::jsonb, 'sent', now())`,
            [owner.id, orgId, owner.email, vars],
          );
        }
      }

      return {
        id: s.id as string,
        kind: s.kind as string,
        bankCode: (s.bank_code as string | null) ?? null,
        rail: (s.rail as string | null) ?? null,
        accountLast4: s.account_last4 as string,
        resolvedName: s.resolved_name as string,
        nameVerified: s.name_verified as boolean,
        isDefault: s.is_default as boolean,
        payoutFrequency: s.payout_frequency as string,
        currency: s.currency as string,
      };
    });
  }

  async uploadKycDocument(
    orgId: string,
    userId: string,
    docType: string,
    fileBuffer: Buffer,
    expiresAt?: string,
  ) {
    if (!(ALL_ALLOWED_DOC_TYPES as readonly string[]).includes(docType)) {
      throw new BadRequestException('Invalid docType');
    }

    const detected = detectAllowedKycFileType(fileBuffer);
    const key = `kyc/${orgId}/${randomUUID()}.${detected.ext}`;
    const uploaded = await this.storage.uploadPrivateKycDocument(key, fileBuffer);

    const parsedExpiry = expiresAt ? new Date(expiresAt) : null;
    if (parsedExpiry && Number.isNaN(parsedExpiry.getTime())) {
      throw new BadRequestException('Invalid expiresAt date');
    }

    const res = await this.pool.query(
      `INSERT INTO sika.kyc_documents (organization_id, user_id, doc_type, storage_key, sha256, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, doc_type, storage_key, sha256, status, expires_at, uploaded_at`,
      [orgId, userId, docType, uploaded.storageKey, uploaded.sha256, parsedExpiry],
    );
    return res.rows[0];
  }

  async getGoLiveChecklist(orgId: string) {
    const orgRes = await this.pool.query(`SELECT * FROM sika.organizations WHERE id = $1`, [orgId]);
    if (orgRes.rowCount === 0) {
      throw new NotFoundException('Organization not found');
    }
    const org = orgRes.rows[0]!;
    if (org.type === 'developer') {
      throw new BadRequestException('Developer accounts go live through a business merchant account');
    }

    const bpRes = await this.pool.query(
      `SELECT * FROM sika.business_profiles WHERE organization_id = $1`,
      [orgId],
    );
    const bp = bpRes.rows[0] as Record<string, unknown> | undefined;

    const docsRes = await this.pool.query(
      `SELECT DISTINCT ON (doc_type)
              id, doc_type, status, rejection_reason, requested_more_note, expires_at, uploaded_at
       FROM sika.kyc_documents
       WHERE organization_id = $1
       ORDER BY doc_type, uploaded_at DESC`,
      [orgId],
    );
    const docByType = new Map(docsRes.rows.map((d) => [d.doc_type as string, d]));

    const saRes = await this.pool.query(
      `SELECT id, kind, bank_code, rail, account_last4, resolved_name
       FROM sika.settlement_accounts
       WHERE organization_id = $1 AND disabled_at IS NULL
       LIMIT 1`,
      [orgId],
    );

    const defs = getChecklistForBusiness(
      org.type as string,
      (bp?.business_tier as string | undefined) ?? 'starter',
      (bp?.business_type as string | undefined) ?? 'starter',
    );

    const items = defs.map((def) => {
      const doc = docByType.get(def.docType);
      return {
        docType: def.docType,
        label: def.label,
        required: def.required,
        documentId: (doc?.id as string | undefined) ?? null,
        status: (doc?.status as string | undefined) ?? 'missing',
        rejectionReason: (doc?.rejection_reason as string | undefined) ?? null,
        requestedMoreNote: (doc?.requested_more_note as string | undefined) ?? null,
        expiresAt: doc?.expires_at ?? null,
        uploadedAt: doc?.uploaded_at ?? null,
      };
    });

    const requiredItems = items.filter((i) => i.required);
    const completedRequired = requiredItems.filter(
      (i) => i.status !== 'missing' && i.status !== 'rejected',
    ).length;

    const profileComplete = Boolean(bp);
    const payoutComplete = (saRes.rowCount ?? 0) > 0;
    const totalSteps = requiredItems.length + 2;
    const completedSteps =
      completedRequired + (profileComplete ? 1 : 0) + (payoutComplete ? 1 : 0);

    return {
      organizationId: orgId,
      orgStatus: org.status as string,
      kycStatus: (bp?.kyc_status as string | undefined) ?? 'not_started',
      businessTier: (bp?.business_tier as string | undefined) ?? 'starter',
      businessType: (bp?.business_type as string | undefined) ?? 'starter',
      profileComplete,
      payoutComplete,
      progress: {
        completed: completedSteps,
        total: totalSteps,
        percent: totalSteps > 0 ? Math.round((completedSteps / totalSteps) * 100) : 0,
      },
      flags: {
        nameMatchFlagged: Boolean(bp?.name_match_flagged),
        duplicateFlagged: Boolean(bp?.duplicate_flagged),
        flagNotes: (bp?.flag_notes as string | null) ?? null,
      },
      items,
    };
  }

  async getKycDocumentSignedUrl(orgId: string, docId: string) {
    const res = await this.pool.query(
      `SELECT storage_key FROM sika.kyc_documents WHERE id = $1 AND organization_id = $2`,
      [docId, orgId],
    );
    if (res.rowCount === 0) {
      throw new NotFoundException('KYC document not found');
    }
    const expiresInSeconds = 300;
    const url = await this.storage.getSignedViewUrl(
      res.rows[0]!.storage_key as string,
      expiresInSeconds,
    );
    return { url, expiresInSeconds };
  }

  async submitForKycReview(orgId: string, userId: string) {
    return withTransaction(this.pool, async (client) => {
      const orgRes = await client.query(`SELECT * FROM organizations WHERE id = $1`, [orgId]);
      if (orgRes.rowCount === 0) throw new NotFoundException('Organization not found');
      const org = orgRes.rows[0]!;
      if (org.type === 'developer') {
        throw new BadRequestException('Developer accounts cannot submit KYC directly');
      }

      const bp = await client.query(
        `SELECT * FROM business_profiles WHERE organization_id = $1`,
        [orgId],
      );
      if (bp.rowCount === 0) {
        throw new BadRequestException('Complete business profile before submitting for KYC review');
      }
      const profile = bp.rows[0]!;

      const notes: string[] = [];
      let nameMatchFlagged = false;
      let duplicateFlagged = false;

      const saRes = await client.query(
        `SELECT resolved_name, account_last4, bank_code, rail
         FROM settlement_accounts
         WHERE organization_id = $1 AND disabled_at IS NULL
         LIMIT 1`,
        [orgId],
      );
      if ((saRes.rowCount ?? 0) > 0) {
        const sa = saRes.rows[0]!;
        const targetName = ((org.legal_name ?? org.display_name) as string).toLowerCase();
        const acctName = ((sa.resolved_name as string | null) ?? '').toLowerCase();
        if (
          acctName &&
          !acctName.includes(targetName.split(' ')[0] ?? '') &&
          !targetName.includes(acctName.split(' ')[0] ?? '')
        ) {
          nameMatchFlagged = true;
          notes.push(
            `Payout account name (${sa.resolved_name}) differs from business name (${org.legal_name ?? org.display_name})`,
          );
        }
        const dupSa = await client.query(
          `SELECT organization_id FROM settlement_accounts
           WHERE organization_id <> $1 AND account_last4 = $2 AND COALESCE(bank_code, rail::text) = $3 AND disabled_at IS NULL
           LIMIT 1`,
          [orgId, sa.account_last4, sa.bank_code ?? sa.rail],
        );
        if ((dupSa.rowCount ?? 0) > 0) {
          duplicateFlagged = true;
          notes.push('Payout account matches another organization');
        }
      }

      if (profile.registration_number) {
        const dupReg = await client.query(
          `SELECT organization_id FROM business_profiles
           WHERE organization_id <> $1 AND registration_number = $2
           LIMIT 1`,
          [orgId, profile.registration_number],
        );
        if ((dupReg.rowCount ?? 0) > 0) {
          duplicateFlagged = true;
          notes.push('Registration number matches another organization');
        }
      }

      const dupGhanaCard = await client.query(
        `SELECT om2.organization_id
         FROM sika.organization_members om1
         JOIN sika.users u ON u.id = om1.user_id
         JOIN sika.organization_members om2 ON om2.user_id = om1.user_id AND om2.organization_id <> om1.organization_id
         WHERE om1.organization_id = $1 AND om1.removed_at IS NULL AND om2.removed_at IS NULL
           AND u.ghana_card_hash IS NOT NULL
         LIMIT 1`,
        [orgId],
      );
      if ((dupGhanaCard.rowCount ?? 0) > 0) {
        duplicateFlagged = true;
        notes.push('Owner Ghana Card is linked to another organization');
      }

      await client.query(
        `UPDATE business_profiles
         SET kyc_status = 'in_review',
             name_match_flagged = $2,
             duplicate_flagged = $3,
             flag_notes = $4
         WHERE organization_id = $1`,
        [orgId, nameMatchFlagged, duplicateFlagged, notes.length > 0 ? notes.join('; ') : null],
      );
      await client.query(
        `UPDATE organizations SET status = 'in_review' WHERE id = $1 AND status IN ('test_only', 'invited')`,
        [orgId],
      );
      await client.query(
        `UPDATE developer_merchant_links
         SET status = 'pending_kyc', updated_at = now()
         WHERE merchant_org_id = $1 AND status = 'invited'`,
        [orgId],
      );
      await client.query(
        `INSERT INTO audit_logs (actor_type, actor_id, organization_id, action, entity_type, entity_id, after)
         VALUES ('user', $1, $2, 'kyc.submitted', 'organization', $2, $3::jsonb)`,
        [userId, orgId, JSON.stringify({ status: 'in_review', nameMatchFlagged, duplicateFlagged })],
      );

      return { status: 'in_review', nameMatchFlagged, duplicateFlagged };
    });
  }

  async acceptInvite(userId: string, inviteId: string) {
    return withTransaction(this.pool, async (client) => {
      const userRes = await client.query(
        `SELECT id, email, phone_e164 FROM sika.users WHERE id = $1`,
        [userId],
      );
      if (userRes.rowCount === 0) throw new NotFoundException('User not found');
      const user = userRes.rows[0]!;

      const invRes = await client.query(
        `SELECT oi.*, o.status AS org_status
         FROM sika.organization_invites oi
         JOIN sika.organizations o ON o.id = oi.organization_id
         WHERE oi.id = $1 AND oi.accepted_at IS NULL AND oi.expires_at > now()
         FOR UPDATE OF oi`,
        [inviteId],
      );
      if (invRes.rowCount === 0) {
        throw new NotFoundException('Invite not found or expired');
      }
      const inv = invRes.rows[0]!;

      const emailMatch =
        inv.email && user.email && (inv.email as string).toLowerCase() === (user.email as string).toLowerCase();
      const phoneMatch =
        inv.phone_e164 && user.phone_e164 && inv.phone_e164 === user.phone_e164;
      if (!emailMatch && !phoneMatch) {
        throw new BadRequestException('This invitation belongs to a different user');
      }

      await client.query(
        `INSERT INTO sika.organization_members (organization_id, user_id, role, invited_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (organization_id, user_id) DO UPDATE SET role = EXCLUDED.role, removed_at = NULL`,
        [inv.organization_id, userId, inv.role, inv.invited_by],
      );
      await client.query(
        `UPDATE sika.organization_invites SET accepted_at = now() WHERE id = $1`,
        [inviteId],
      );

      if (inv.role === 'developer') {
        const devOrgRes = await client.query(
          `SELECT o.id FROM sika.organizations o
           JOIN sika.organization_members om ON om.organization_id = o.id
           WHERE om.user_id = $1 AND om.removed_at IS NULL AND o.type = 'developer'
           LIMIT 1`,
          [userId],
        );
        if ((devOrgRes.rowCount ?? 0) > 0) {
          const linkStatus = inv.org_status === 'live' ? 'active' : 'pending_kyc';
          await client.query(
            `INSERT INTO sika.developer_merchant_links (developer_org_id, merchant_org_id, status, created_by)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (developer_org_id, merchant_org_id) DO UPDATE SET status = EXCLUDED.status, updated_at = now()`,
            [devOrgRes.rows[0]!.id, inv.organization_id, linkStatus, inv.invited_by],
          );
        }
      }

      return {
        organizationId: inv.organization_id as string,
        role: inv.role as string,
        accepted: true,
      };
    });
  }

  async getBalances(orgId: string, livemode: boolean) {
    return withTransaction(this.pool, async (client) => {
      const results: Record<string, { balanceMinor: string; heldMinor: string; availableMinor: string }> = {};
      for (const purpose of ['available', 'pending', 'reserve'] as const) {
        const acct = await this.ledger.ensureAccount(client, {
          ownerType: 'organization',
          ownerId: orgId,
          purpose,
          currency: 'GHS',
          livemode,
          normalBalance: 'credit',
          allowNegative: false,
          name: `Org ${orgId} (${livemode ? 'live' : 'test'} ${purpose})`,
        });
        const bal = await this.ledger.getBalance(client, acct.id);
        results[purpose] = {
          balanceMinor: bal.balanceMinor.toString(),
          heldMinor: bal.heldMinor.toString(),
          availableMinor: bal.availableMinor.toString(),
        };
      }
      return { organizationId: orgId, currency: 'GHS', livemode, balances: results };
    });
  }

  private mapOrg(row: Record<string, unknown>) {
    return {
      id: row.id as string,
      publicId: row.public_id as string,
      type: row.type as string,
      displayName: row.display_name as string,
      legalName: (row.legal_name as string | null) ?? null,
      category: (row.category as string | null) ?? null,
      country: row.country as string,
      defaultCurrency: row.default_currency as string,
      status: row.status as string,
      riskTier: row.risk_tier as string,
      createdAt: row.created_at,
    };
  }
}
