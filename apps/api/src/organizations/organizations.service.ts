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
       WHERE om.user_id = $1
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
      businessType: 'sole_trader' | 'partnership' | 'limited_company' | 'ngo_or_church' | 'public_body';
      registrationNumber?: string;
      tin?: string;
      registeredAddress?: string;
      city?: string;
      region?: string;
      websiteUrl?: string;
      expectedMonthlyVolumeMinor?: number | string;
      developerUseCase?: string;
      acceptTermsVersion?: string;
    },
    meta: { ip?: string; userAgent?: string },
  ) {
    if (input.businessType !== 'sole_trader' && !input.registrationNumber?.trim()) {
      throw new BadRequestException('registrationNumber is required for non-sole-trader businesses');
    }

    const expectedVol =
      input.expectedMonthlyVolumeMinor !== undefined
        ? toMinorUnits(input.expectedMonthlyVolumeMinor).toString()
        : null;

    return withTransaction(this.pool, async (client) => {
      const res = await client.query(
        `INSERT INTO business_profiles
           (organization_id, business_type, registration_number, tin, registered_address,
            city, region, website_url, expected_monthly_volume_minor, developer_use_case, kyc_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending')
         ON CONFLICT (organization_id) DO UPDATE SET
           business_type = EXCLUDED.business_type,
           registration_number = EXCLUDED.registration_number,
           tin = EXCLUDED.tin,
           registered_address = EXCLUDED.registered_address,
           city = EXCLUDED.city,
           region = EXCLUDED.region,
           website_url = EXCLUDED.website_url,
           expected_monthly_volume_minor = EXCLUDED.expected_monthly_volume_minor,
           developer_use_case = EXCLUDED.developer_use_case,
           kyc_status = CASE WHEN business_profiles.kyc_status = 'not_started' THEN 'pending' ELSE business_profiles.kyc_status END
         RETURNING *`,
        [
          orgId,
          input.businessType,
          input.registrationNumber?.trim() ?? null,
          input.tin?.trim() ?? null,
          input.registeredAddress?.trim() ?? null,
          input.city?.trim() ?? null,
          input.region?.trim() ?? null,
          input.websiteUrl?.trim() ?? null,
          expectedVol,
          input.developerUseCase ?? null,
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
    docType:
      | 'ghana_card_front'
      | 'ghana_card_back'
      | 'selfie'
      | 'business_registration'
      | 'tin_certificate'
      | 'proof_of_address'
      | 'board_resolution'
      | 'other',
    fileBuffer: Buffer,
  ) {
    const allowedDocTypes = [
      'ghana_card_front',
      'ghana_card_back',
      'selfie',
      'business_registration',
      'tin_certificate',
      'proof_of_address',
      'board_resolution',
      'other',
    ];
    if (!allowedDocTypes.includes(docType)) {
      throw new BadRequestException('Invalid docType');
    }

    const detected = detectAllowedKycFileType(fileBuffer);
    const key = `kyc/${orgId}/${randomUUID()}.${detected.ext}`;
    const uploaded = await this.storage.uploadPrivateKycDocument(key, fileBuffer);

    const res = await this.pool.query(
      `INSERT INTO sika.kyc_documents (organization_id, user_id, doc_type, storage_key, sha256)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, doc_type, storage_key, sha256, status, uploaded_at`,
      [orgId, userId, docType, uploaded.storageKey, uploaded.sha256],
    );
    return res.rows[0];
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
      const bp = await client.query(
        `SELECT kyc_status FROM business_profiles WHERE organization_id = $1`,
        [orgId],
      );
      if (bp.rowCount === 0) {
        throw new BadRequestException('Complete business profile before submitting for KYC review');
      }

      await client.query(
        `UPDATE business_profiles SET kyc_status = 'in_review' WHERE organization_id = $1`,
        [orgId],
      );
      await client.query(
        `UPDATE organizations SET status = 'in_review' WHERE id = $1 AND status = 'test_only'`,
        [orgId],
      );
      await client.query(
        `INSERT INTO audit_logs (actor_type, actor_id, organization_id, action, entity_type, entity_id, after)
         VALUES ('user', $1, $2, 'kyc.submitted', 'organization', $2, '{"status":"in_review"}'::jsonb)`,
        [userId, orgId],
      );

      return { status: 'in_review' };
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
