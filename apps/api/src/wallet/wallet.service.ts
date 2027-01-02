import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { LedgerError, LedgerService, withTransaction } from '@sika/ledger';
import { SandboxAggregatorAdapter } from '@sika/providers';
import {
  assertPositiveMinor,
  decryptField,
  encryptField,
  generateReference,
  guessGhanaMobileRail,
  normalizeGhanaPhone,
  signHmacSha256,
  toMinorUnits,
  verifyHmacSha256,
  type CurrencyCode,
  type RailCode,
} from '@sika/shared';
import { AuthService } from '../auth/auth.service.js';
import { loadConfig } from '../config.js';
import { PG_POOL } from '../database/database.module.js';

@Injectable()
export class WalletService {
  private readonly config = loadConfig();
  private readonly adapter = new SandboxAggregatorAdapter();

  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  assertLivemodeAllowed(livemode: boolean): void {
    const liveEnabled =
      process.env.CONSUMER_WALLET_LIVE_ENABLED === 'true' ||
      this.config.consumerWalletLiveEnabled === true;
    if (livemode && !liveEnabled) {
      throw new ForbiddenException(
        'Consumer wallet live mode is disabled until e-money licence is active',
      );
    }
  }

  private requireIdempotencyKey(key: string | undefined): string {
    if (!key?.trim()) {
      throw new BadRequestException('Idempotency-Key header is required');
    }
    return key.trim();
  }

  private async assertWalletPin(userId: string, pin: string): Promise<void> {
    const ok = await this.auth.verifyWalletPin(userId, pin);
    if (!ok) {
      throw new UnauthorizedException('Invalid wallet PIN');
    }
  }

  async ensureWallet(client: pg.PoolClient, userId: string, livemode: boolean) {
    this.assertLivemodeAllowed(livemode);
    const existing = await client.query(
      `SELECT * FROM sika.wallets WHERE user_id = $1 AND currency = 'GHS' AND livemode = $2`,
      [userId, livemode],
    );
    if (existing.rowCount && existing.rowCount > 0) {
      return existing.rows[0]!;
    }

    const acct = await this.ledger.ensureAccount(client, {
      ownerType: 'wallet',
      ownerId: userId,
      purpose: 'available',
      currency: 'GHS',
      livemode,
      normalBalance: 'credit',
      allowNegative: false,
      name: `Wallet ${userId} (${livemode ? 'live' : 'test'} GHS)`,
    });

    const created = await client.query(
      `INSERT INTO sika.wallets (user_id, currency, livemode, ledger_account_id)
       VALUES ($1, 'GHS', $2, $3)
       ON CONFLICT (user_id, currency, livemode) DO UPDATE SET user_id = EXCLUDED.user_id
       RETURNING *`,
      [userId, livemode, acct.id],
    );
    return created.rows[0]!;
  }

  private async enforceTierLimits(
    client: pg.PoolClient,
    params: {
      walletId: string;
      ledgerAccountId: string;
      kycTier: string;
      direction: 'in' | 'out';
      amountMinor: bigint;
    },
  ): Promise<void> {
    const limRes = await client.query(
      `SELECT * FROM sika.wallet_tier_limits WHERE tier = $1::sika.wallet_kyc_tier AND currency = 'GHS'`,
      [params.kycTier],
    );
    if (limRes.rowCount === 0) return;
    const lim = limRes.rows[0]!;

    if (params.direction === 'in') {
      const bal = await this.ledger.getBalance(client, params.ledgerAccountId);
      const maxBal = toMinorUnits(lim.max_balance_minor as string);
      if (bal.balanceMinor + params.amountMinor > maxBal) {
        throw new BadRequestException(
          `Exceeds tier ${params.kycTier} max balance limit (${maxBal})`,
        );
      }
      return;
    }

    const singleMax = toMinorUnits(lim.single_txn_minor as string);
    if (params.amountMinor > singleMax) {
      throw new BadRequestException(
        `Exceeds tier ${params.kycTier} single transaction limit (${singleMax})`,
      );
    }

    const usage = await client.query(
      `SELECT
         COALESCE(SUM(amount_minor) FILTER (
           WHERE created_at >= (date_trunc('day', now() AT TIME ZONE 'Africa/Accra') AT TIME ZONE 'Africa/Accra')
         ), 0)::bigint AS daily_out,
         COALESCE(SUM(amount_minor) FILTER (
           WHERE created_at >= (date_trunc('month', now() AT TIME ZONE 'Africa/Accra') AT TIME ZONE 'Africa/Accra')
         ), 0)::bigint AS monthly_out
       FROM sika.transfers
       WHERE from_wallet_id = $1 AND status IN ('pending', 'succeeded')`,
      [params.walletId],
    );
    const dailyOut = toMinorUnits(usage.rows[0]!.daily_out as string);
    const monthlyOut = toMinorUnits(usage.rows[0]!.monthly_out as string);
    const dailyMax = toMinorUnits(lim.daily_out_minor as string);
    const monthlyMax = toMinorUnits(lim.monthly_out_minor as string);

    if (dailyOut + params.amountMinor > dailyMax) {
      throw new BadRequestException(`Exceeds tier ${params.kycTier} daily limit (${dailyMax})`);
    }
    if (monthlyOut + params.amountMinor > monthlyMax) {
      throw new BadRequestException(`Exceeds tier ${params.kycTier} monthly limit (${monthlyMax})`);
    }
  }

  async getSummary(userId: string, livemode: boolean) {
    this.assertLivemodeAllowed(livemode);
    return withTransaction(this.pool, async (client) => {
      const wallet = await this.ensureWallet(client, userId, livemode);
      const bal = await this.ledger.getBalance(client, wallet.ledger_account_id as string);
      const [sources, transfers, bills, susu] = await Promise.all([
        client.query(
          `SELECT id, kind, rail, account_last4, resolved_name FROM sika.funding_sources WHERE user_id = $1`,
          [userId],
        ),
        client.query(
          `SELECT id, reference, kind, recipient_name_resolved, external_account_e164, amount_minor, fee_minor, note, status, created_at, from_wallet_id, to_wallet_id
           FROM sika.transfers
           WHERE from_wallet_id = $1 OR to_wallet_id = $1
           ORDER BY created_at DESC LIMIT 30`,
          [wallet.id],
        ),
        client.query(
          `SELECT bp.id, bp.reference, b.name AS biller_name, b.category, bp.customer_account, bp.amount_minor, bp.status, bp.token, bp.created_at
           FROM sika.bill_payments bp
           JOIN sika.billers b ON b.id = bp.biller_id
           WHERE bp.wallet_id = $1
           ORDER BY bp.created_at DESC LIMIT 20`,
          [wallet.id],
        ),
        client.query(
          `SELECT sg.id, sg.name, sg.contribution_minor, sg.frequency, sg.status, sm.payout_position
           FROM sika.susu_members sm
           JOIN sika.susu_groups sg ON sg.id = sm.group_id
           WHERE sm.user_id = $1 AND sm.left_at IS NULL`,
          [userId],
        ),
      ]);

      return {
        wallet: {
          id: wallet.id,
          currency: wallet.currency,
          livemode: wallet.livemode,
          kycTier: wallet.kyc_tier,
          balanceMinor: bal.balanceMinor.toString(),
          availableMinor: bal.availableMinor.toString(),
        },
        fundingSources: sources.rows,
        transfers: transfers.rows,
        billPayments: bills.rows,
        susuGroups: susu.rows,
      };
    });
  }

  async linkFundingSource(
    userId: string,
    livemode: boolean,
    input: { rail: 'mtn_momo' | 'telecel_cash' | 'at_money'; accountNumber: string },
  ) {
    this.assertLivemodeAllowed(livemode);
    const phone = normalizeGhanaPhone(input.accountNumber);
    const resolved = await this.adapter.resolveAccountName(input.rail, phone);
    const last4 = phone.slice(-4);
    const ciphertext = encryptField(phone, this.config.encryptionKeyHex);

    const res = await this.pool.query(
      `INSERT INTO sika.funding_sources
         (user_id, kind, rail, account_number_ciphertext, account_last4, resolved_name)
       VALUES ($1, 'mobile_money', $2, $3, $4, $5)
       RETURNING id, kind, rail, account_last4, resolved_name`,
      [userId, input.rail, ciphertext, last4, resolved.resolvedName],
    );
    return res.rows[0]!;
  }

  async lookupRecipient(identifier: string, rail?: RailCode) {
    const clean = identifier.trim();
    if (!clean) throw new BadRequestException('identifier is required');

    if (clean.startsWith('@')) {
      const uRes = await this.pool.query(
        `SELECT id, full_name, phone_e164, sika_tag FROM sika.users WHERE lower(sika_tag) = lower($1)`,
        [clean.slice(1)],
      );
      if (uRes.rowCount === 0) throw new NotFoundException('Sika tag not found');
      const u = uRes.rows[0]!;
      return {
        kind: 'sika_user',
        userId: u.id,
        resolvedName: u.full_name,
        sikaTag: `@${u.sika_tag as string}`,
        phoneE164: u.phone_e164,
      };
    }

    const phone = normalizeGhanaPhone(clean);
    const uRes = await this.pool.query(
      `SELECT id, full_name, phone_e164, sika_tag FROM sika.users WHERE phone_e164 = $1`,
      [phone],
    );
    if (uRes.rowCount && uRes.rowCount > 0) {
      const u = uRes.rows[0]!;
      return {
        kind: 'sika_user',
        userId: u.id,
        resolvedName: u.full_name,
        sikaTag: u.sika_tag ? `@${u.sika_tag as string}` : null,
        phoneE164: u.phone_e164,
      };
    }

    const targetRail: RailCode = rail ?? guessGhanaMobileRail(phone) ?? 'mtn_momo';
    const resolved = await this.adapter.resolveAccountName(targetRail, phone);
    return {
      kind: 'external_momo',
      rail: targetRail,
      phoneE164: phone,
      resolvedName: resolved.resolvedName,
    };
  }

  async topUp(
    userId: string,
    livemode: boolean,
    idempotencyKey: string | undefined,
    input: { fundingSourceId: string; amountMinor: number | string },
  ) {
    this.assertLivemodeAllowed(livemode);
    const idem = this.requireIdempotencyKey(idempotencyKey);
    const amountMinor = assertPositiveMinor(input.amountMinor, 'amountMinor');

    return withTransaction(this.pool, async (client) => {
      const dup = await client.query(
        `SELECT * FROM sika.transfers WHERE initiated_by = $1 AND idempotency_key = $2`,
        [userId, idem],
      );
      if (dup.rowCount && dup.rowCount > 0) return dup.rows[0]!;

      const fsRes = await client.query(
        `SELECT * FROM sika.funding_sources WHERE id = $1 AND user_id = $2`,
        [input.fundingSourceId, userId],
      );
      if (fsRes.rowCount === 0) throw new NotFoundException('Funding source not found');

      const wallet = await this.ensureWallet(client, userId, livemode);
      await this.enforceTierLimits(client, {
        walletId: wallet.id as string,
        ledgerAccountId: wallet.ledger_account_id as string,
        kycTier: wallet.kyc_tier as string,
        direction: 'in',
        amountMinor,
      });

      const fs = fsRes.rows[0]!;
      const fsPhone = decryptField(
        fs.account_number_ciphertext as Buffer,
        this.config.encryptionKeyHex,
      );

      const ref = generateReference('TP');
      const extRes = await this.adapter.initiateCollection({
        paymentReference: ref,
        amountMinor,
        currency: 'GHS',
        rail: fs.rail as RailCode,
        payerPhoneE164: fsPhone,
      });

      const tRes = await client.query(
        `INSERT INTO sika.transfers
           (reference, kind, to_wallet_id, funding_source_id, amount_minor, currency, note, provider_reference, initiated_by, idempotency_key)
         VALUES ($1, 'topup', $2, $3, $4, 'GHS', 'Wallet top-up', $5, $6, $7)
         RETURNING *`,
        [
          ref,
          wallet.id,
          input.fundingSourceId,
          amountMinor.toString(),
          extRes.providerReference,
          userId,
          idem,
        ],
      );
      const transfer = tRes.rows[0]!;

      await client.query(`UPDATE sika.transfers SET status = 'pending' WHERE id = $1`, [transfer.id]);

      if (extRes.status === 'failed') {
        const failed = await client.query(
          `UPDATE sika.transfers SET status = 'failed', completed_at = now() WHERE id = $1 RETURNING *`,
          [transfer.id],
        );
        await client.query(
          `INSERT INTO sika.notifications (user_id, channel, destination, template, variables)
           VALUES ($1, 'sms', $2, 'topup_failed', $3::jsonb)`,
          [
            userId,
            fsPhone,
            JSON.stringify({
              reference: ref,
              amountMinor: amountMinor.toString(),
              reason: extRes.providerMessage || 'Provider declined top-up',
            }),
          ],
        );
        return failed.rows[0]!;
      }

      // Top-up stays 'pending' until a confirmed, amount-matched callback arrives from the provider.
      const pendingRes = await client.query(
        `SELECT * FROM sika.transfers WHERE id = $1`,
        [transfer.id],
      );
      return pendingRes.rows[0]!;
    });
  }

  async sendMoney(
    userId: string,
    livemode: boolean,
    idempotencyKey: string | undefined,
    input: {
      identifier: string;
      rail?: RailCode;
      amountMinor: number | string;
      note?: string;
      pin: string;
    },
  ) {
    this.assertLivemodeAllowed(livemode);
    const idem = this.requireIdempotencyKey(idempotencyKey);
    const amountMinor = assertPositiveMinor(input.amountMinor, 'amountMinor');

    // Verify PIN before transaction (Phase 2 DB-persisted 3-attempt lockout)
    await this.assertWalletPin(userId, input.pin);

    const recipient = await this.lookupRecipient(input.identifier, input.rail);

    try {
      return await withTransaction(this.pool, async (client) => {
        const dup = await client.query(
          `SELECT * FROM sika.transfers WHERE initiated_by = $1 AND idempotency_key = $2`,
          [userId, idem],
        );
        if (dup.rowCount && dup.rowCount > 0) return dup.rows[0]!;

        const senderWallet = await this.ensureWallet(client, userId, livemode);
      await this.enforceTierLimits(client, {
        walletId: senderWallet.id as string,
        ledgerAccountId: senderWallet.ledger_account_id as string,
        kycTier: senderWallet.kyc_tier as string,
        direction: 'out',
        amountMinor,
      });

      const ref = generateReference('SK');

      if (recipient.kind === 'sika_user') {
        const targetWallet = await this.ensureWallet(client, recipient.userId as string, livemode);
        await this.enforceTierLimits(client, {
          walletId: targetWallet.id as string,
          ledgerAccountId: targetWallet.ledger_account_id as string,
          kycTier: targetWallet.kyc_tier as string,
          direction: 'in',
          amountMinor,
        });

        const tRes = await client.query(
          `INSERT INTO sika.transfers
             (reference, kind, from_wallet_id, to_wallet_id, recipient_name_resolved, amount_minor, currency, note, initiated_by, idempotency_key)
           VALUES ($1, 'p2p', $2, $3, $4, $5, 'GHS', $6, $7, $8)
           RETURNING *`,
          [
            ref,
            senderWallet.id,
            targetWallet.id,
            recipient.resolvedName,
            amountMinor.toString(),
            input.note ?? null,
            userId,
            idem,
          ],
        );
        const transfer = tRes.rows[0]!;
        await client.query(`UPDATE sika.transfers SET status = 'pending' WHERE id = $1`, [transfer.id]);
        const done = await client.query(
          `UPDATE sika.transfers SET status = 'succeeded' WHERE id = $1 RETURNING *`,
          [transfer.id],
        );

        await this.ledger.postJournal(client, {
          type: 'p2p_transfer',
          description: `P2P ${ref} to ${recipient.resolvedName as string}`,
          currency: 'GHS',
          livemode,
          sourceType: 'transfer',
          sourceId: transfer.id as string,
          idempotencyKey: `transfer:${transfer.id as string}:p2p`,
          lines: [
            { accountId: senderWallet.ledger_account_id as string, direction: 'debit', amountMinor },
            { accountId: targetWallet.ledger_account_id as string, direction: 'credit', amountMinor },
          ],
        });

        return done.rows[0]!;
      }

      // External MoMo send via SandboxAggregatorAdapter (disbursement, NOT collection):
      // 1. On send: wallet/available -> wallet/payout_clearing while pending
      const tRes = await client.query(
        `INSERT INTO sika.transfers
           (reference, kind, from_wallet_id, external_rail, external_account_e164, recipient_name_resolved, amount_minor, currency, note, initiated_by, idempotency_key)
         VALUES ($1, 'to_external_momo', $2, $3, $4, $5, $6, 'GHS', $7, $8, $9)
         RETURNING *`,
        [
          ref,
          senderWallet.id,
          recipient.rail,
          recipient.phoneE164,
          recipient.resolvedName,
          amountMinor.toString(),
          input.note ?? null,
          userId,
          idem,
        ],
      );
      const transfer = tRes.rows[0]!;
      await client.query(`UPDATE sika.transfers SET status = 'pending' WHERE id = $1`, [transfer.id]);

      const walletClearingAcct = await this.ledger.ensureAccount(client, {
        ownerType: 'wallet',
        ownerId: userId,
        purpose: 'payout_clearing',
        currency: 'GHS',
        livemode,
        normalBalance: 'credit',
        allowNegative: false,
        name: `Wallet ${userId} (${livemode ? 'live' : 'test'} payout_clearing)`,
      });

      const origTx = await this.ledger.postJournal(client, {
        type: 'payout',
        description: `External MoMo send ${ref} (to payout_clearing)`,
        currency: 'GHS',
        livemode,
        sourceType: 'transfer',
        sourceId: transfer.id as string,
        idempotencyKey: `transfer:${transfer.id as string}:send`,
        lines: [
          { accountId: senderWallet.ledger_account_id as string, direction: 'debit', amountMinor },
          { accountId: walletClearingAcct.id, direction: 'credit', amountMinor },
        ],
      });

      // 2. Call initiateDisbursement on provider
      const extRes = await this.adapter.initiateDisbursement({
        transferReference: ref,
        amountMinor,
        currency: 'GHS',
        rail: recipient.rail as RailCode,
        recipientPhoneE164: recipient.phoneE164 as string,
        description: input.note ?? `External MoMo send ${ref}`,
      });

      await client.query(
        `UPDATE sika.transfers SET provider_reference = $1 WHERE id = $2`,
        [extRes.providerReference, transfer.id],
      );

      if (extRes.status === 'failed') {
        await this.ledger.postJournal(client, {
          type: 'adjustment',
          description: `Reversal of failed external MoMo send ${ref}`,
          currency: 'GHS',
          livemode,
          sourceType: 'transfer',
          sourceId: transfer.id as string,
          idempotencyKey: `transfer:${transfer.id as string}:reversal`,
          reversesId: origTx.id,
          lines: [
            { accountId: walletClearingAcct.id, direction: 'debit', amountMinor },
            { accountId: senderWallet.ledger_account_id as string, direction: 'credit', amountMinor },
          ],
        });

        const failed = await client.query(
          `UPDATE sika.transfers SET status = 'failed', completed_at = now() WHERE id = $1 RETURNING *`,
          [transfer.id],
        );

        const userRow = await client.query(`SELECT phone_e164 FROM sika.users WHERE id = $1`, [userId]);
        await client.query(
          `INSERT INTO sika.notifications (user_id, channel, destination, template, variables)
           VALUES ($1, 'sms', $2, 'transfer_failed', $3::jsonb)`,
          [
            userId,
            (userRow.rows[0]?.phone_e164 as string | undefined) ?? (recipient.phoneE164 as string),
            JSON.stringify({
              reference: ref,
              amountMinor: amountMinor.toString(),
              recipient: recipient.resolvedName,
              reason: extRes.providerMessage || 'Provider transfer failed',
            }),
          ],
        );
        return failed.rows[0]!;
      }

      if (extRes.status === 'pending') {
        const pendingRow = await client.query(`SELECT * FROM sika.transfers WHERE id = $1`, [
          transfer.id,
        ]);
        return pendingRow.rows[0]!;
      }

      // 3. Confirmed: payout_clearing -> pool
      const poolAcct = await this.ledger.ensureAccount(client, {
        ownerType: 'platform',
        ownerId: null,
        purpose: 'pool',
        currency: 'GHS',
        livemode,
        normalBalance: 'debit',
        allowNegative: true,
        name: `Platform pool (${livemode ? 'live' : 'test'} GHS)`,
      });

      await this.ledger.postJournal(client, {
        type: 'payout',
        description: `External MoMo confirmed ${ref} (payout_clearing -> pool)`,
        currency: 'GHS',
        livemode,
        sourceType: 'transfer',
        sourceId: transfer.id as string,
        idempotencyKey: `transfer:${transfer.id as string}:confirmed`,
        lines: [
          { accountId: walletClearingAcct.id, direction: 'debit', amountMinor },
          { accountId: poolAcct.id, direction: 'credit', amountMinor },
        ],
      });

      const done = await client.query(
        `UPDATE sika.transfers SET status = 'succeeded', completed_at = now() WHERE id = $1 RETURNING *`,
        [transfer.id],
      );

      return done.rows[0]!;
    });
    } catch (err) {
      if (err instanceof LedgerError) {
        throw new BadRequestException(err.message);
      }
      throw err;
    }
  }

  async withdraw(
    userId: string,
    livemode: boolean,
    idempotencyKey: string | undefined,
    input: { fundingSourceId: string; amountMinor: number | string; pin: string },
  ) {
    this.assertLivemodeAllowed(livemode);
    const idem = this.requireIdempotencyKey(idempotencyKey);
    const amountMinor = assertPositiveMinor(input.amountMinor, 'amountMinor');
    await this.assertWalletPin(userId, input.pin);

    return withTransaction(this.pool, async (client) => {
      const dup = await client.query(
        `SELECT * FROM sika.transfers WHERE initiated_by = $1 AND idempotency_key = $2`,
        [userId, idem],
      );
      if (dup.rowCount && dup.rowCount > 0) return dup.rows[0]!;

      const fsRes = await client.query(
        `SELECT * FROM sika.funding_sources WHERE id = $1 AND user_id = $2`,
        [input.fundingSourceId, userId],
      );
      if (fsRes.rowCount === 0) throw new NotFoundException('Funding source not found');

      const fs = fsRes.rows[0]!;
      const fsPhone = decryptField(
        fs.account_number_ciphertext as Buffer,
        this.config.encryptionKeyHex,
      );

      const wallet = await this.ensureWallet(client, userId, livemode);
      const bal = await this.ledger.getBalance(client, wallet.ledger_account_id as string);
      if (bal.availableMinor < amountMinor) {
        throw new BadRequestException('Insufficient wallet balance');
      }

      await this.enforceTierLimits(client, {
        walletId: wallet.id as string,
        ledgerAccountId: wallet.ledger_account_id as string,
        kycTier: wallet.kyc_tier as string,
        direction: 'out',
        amountMinor,
      });

      const ref = generateReference('WD');
      const tRes = await client.query(
        `INSERT INTO sika.transfers
           (reference, kind, from_wallet_id, funding_source_id, recipient_name_resolved, amount_minor, currency, note, initiated_by, idempotency_key)
         VALUES ($1, 'withdrawal', $2, $3, $4, $5, 'GHS', 'Wallet withdrawal', $6, $7)
         RETURNING *`,
        [
          ref,
          wallet.id,
          input.fundingSourceId,
          fs.resolved_name,
          amountMinor.toString(),
          userId,
          idem,
        ],
      );
      const transfer = tRes.rows[0]!;
      await client.query(`UPDATE sika.transfers SET status = 'pending' WHERE id = $1`, [transfer.id]);

      const walletClearingAcct = await this.ledger.ensureAccount(client, {
        ownerType: 'wallet',
        ownerId: userId,
        purpose: 'payout_clearing',
        currency: 'GHS',
        livemode,
        normalBalance: 'credit',
        allowNegative: false,
        name: `Wallet ${userId} (${livemode ? 'live' : 'test'} payout_clearing)`,
      });

      const origTx = await this.ledger.postJournal(client, {
        type: 'wallet_withdrawal',
        description: `Wallet withdrawal ${ref} (to payout_clearing)`,
        currency: 'GHS',
        livemode,
        sourceType: 'transfer',
        sourceId: transfer.id as string,
        idempotencyKey: `transfer:${transfer.id as string}:send`,
        lines: [
          { accountId: wallet.ledger_account_id as string, direction: 'debit', amountMinor },
          { accountId: walletClearingAcct.id, direction: 'credit', amountMinor },
        ],
      });

      const extRes = await this.adapter.initiateDisbursement({
        transferReference: ref,
        amountMinor,
        currency: 'GHS',
        rail: fs.rail as RailCode,
        recipientPhoneE164: fsPhone,
        description: `Wallet withdrawal ${ref}`,
      });
      await client.query(
        `UPDATE sika.transfers SET provider_reference = $1 WHERE id = $2`,
        [extRes.providerReference, transfer.id],
      );

      if (extRes.status === 'failed') {
        await this.ledger.postJournal(client, {
          type: 'adjustment',
          description: `Reversal of failed withdrawal ${ref}`,
          currency: 'GHS',
          livemode,
          sourceType: 'transfer',
          sourceId: transfer.id as string,
          idempotencyKey: `transfer:${transfer.id as string}:reversal`,
          reversesId: origTx.id,
          lines: [
            { accountId: walletClearingAcct.id, direction: 'debit', amountMinor },
            { accountId: wallet.ledger_account_id as string, direction: 'credit', amountMinor },
          ],
        });
        const failed = await client.query(
          `UPDATE sika.transfers SET status = 'failed', completed_at = now() WHERE id = $1 RETURNING *`,
          [transfer.id],
        );
        await client.query(
          `INSERT INTO sika.notifications (user_id, channel, destination, template, variables)
           VALUES ($1, 'sms', $2, 'withdrawal_failed', $3::jsonb)`,
          [
            userId,
            fsPhone,
            JSON.stringify({
              reference: ref,
              amountMinor: amountMinor.toString(),
              reason: extRes.providerMessage || 'Withdrawal failed at provider',
            }),
          ],
        );
        return failed.rows[0]!;
      }

      if (extRes.status === 'pending') {
        const pendingRow = await client.query(`SELECT * FROM sika.transfers WHERE id = $1`, [
          transfer.id,
        ]);
        return pendingRow.rows[0]!;
      }

      const poolAcct = await this.ledger.ensureAccount(client, {
        ownerType: 'platform',
        ownerId: null,
        purpose: 'pool',
        currency: 'GHS',
        livemode,
        normalBalance: 'debit',
        allowNegative: true,
        name: `Platform pool (${livemode ? 'live' : 'test'} GHS)`,
      });

      await this.ledger.postJournal(client, {
        type: 'wallet_withdrawal',
        description: `Wallet withdrawal confirmed ${ref} (payout_clearing -> pool)`,
        currency: 'GHS',
        livemode,
        sourceType: 'transfer',
        sourceId: transfer.id as string,
        idempotencyKey: `transfer:${transfer.id as string}:confirmed`,
        lines: [
          { accountId: walletClearingAcct.id, direction: 'debit', amountMinor },
          { accountId: poolAcct.id, direction: 'credit', amountMinor },
        ],
      });

      const done = await client.query(
        `UPDATE sika.transfers SET status = 'succeeded', completed_at = now() WHERE id = $1 RETURNING *`,
        [transfer.id],
      );

      return done.rows[0]!;
    });
  }

  /**
   * Resolves a pending disbursement (timeout or unknown status) by querying the provider
   * with retries. Never reverses on unknown/timeout; routes unresolved items to ops review_cases.
   */
  async resolvePendingDisbursement(transferId: string, maxQueryAttempts = 3) {
    return withTransaction(this.pool, async (client) => {
      const tRes = await client.query(
        `SELECT t.*, w.ledger_account_id, w.livemode, w.user_id AS wallet_user_id
         FROM sika.transfers t
         JOIN sika.wallets w ON w.id = t.from_wallet_id
         WHERE t.id = $1 FOR UPDATE OF t`,
        [transferId],
      );
      if (tRes.rowCount === 0) throw new NotFoundException('Transfer not found');
      const transfer = tRes.rows[0]!;
      if (transfer.status !== 'pending') return transfer;

      const providerRef = transfer.provider_reference as string | null;
      let queryStatus: 'pending' | 'succeeded' | 'failed' | 'unknown' = 'unknown';
      let queryMsg = 'Provider status unknown';

      if (providerRef) {
        for (let attempt = 1; attempt <= maxQueryAttempts; attempt++) {
          const res = await this.adapter.queryTransaction(providerRef);
          queryStatus = res.status;
          queryMsg = res.providerMessage ?? queryMsg;
          if (queryStatus === 'succeeded' || queryStatus === 'failed') break;
        }
      }

      const amountMinor = toMinorUnits(transfer.amount_minor as string);
      const livemode = Boolean(transfer.livemode);
      const userId = transfer.wallet_user_id as string;

      const walletClearingAcct = await this.ledger.ensureAccount(client, {
        ownerType: 'wallet',
        ownerId: userId,
        purpose: 'payout_clearing',
        currency: 'GHS',
        livemode,
        normalBalance: 'credit',
        allowNegative: false,
        name: `Wallet ${userId} (${livemode ? 'live' : 'test'} payout_clearing)`,
      });

      if (queryStatus === 'succeeded') {
        const poolAcct = await this.ledger.ensureAccount(client, {
          ownerType: 'platform',
          ownerId: null,
          purpose: 'pool',
          currency: 'GHS',
          livemode,
          normalBalance: 'debit',
          allowNegative: true,
          name: `Platform pool (${livemode ? 'live' : 'test'} GHS)`,
        });
        await this.ledger.postJournal(client, {
          type: transfer.kind === 'withdrawal' ? 'wallet_withdrawal' : 'payout',
          description: `Disbursement confirmed via query ${transfer.reference as string}`,
          currency: 'GHS',
          livemode,
          sourceType: 'transfer',
          sourceId: transfer.id as string,
          idempotencyKey: `transfer:${transfer.id as string}:confirmed`,
          lines: [
            { accountId: walletClearingAcct.id, direction: 'debit', amountMinor },
            { accountId: poolAcct.id, direction: 'credit', amountMinor },
          ],
        });
        const done = await client.query(
          `UPDATE sika.transfers SET status = 'succeeded', completed_at = now() WHERE id = $1 RETURNING *`,
          [transfer.id],
        );
        return done.rows[0]!;
      }

      if (queryStatus === 'failed') {
        const origRes = await client.query(
          `SELECT id FROM sika.ledger_transactions WHERE idempotency_key = $1`,
          [`transfer:${transfer.id as string}:send`],
        );
        await this.ledger.postJournal(client, {
          type: 'adjustment',
          description: `Reversal of failed disbursement ${transfer.reference as string}`,
          currency: 'GHS',
          livemode,
          sourceType: 'transfer',
          sourceId: transfer.id as string,
          idempotencyKey: `transfer:${transfer.id as string}:reversal`,
          reversesId: (origRes.rows[0]?.id as string | undefined) ?? null,
          lines: [
            { accountId: walletClearingAcct.id, direction: 'debit', amountMinor },
            { accountId: transfer.ledger_account_id as string, direction: 'credit', amountMinor },
          ],
        });
        const failed = await client.query(
          `UPDATE sika.transfers SET status = 'failed', completed_at = now() WHERE id = $1 RETURNING *`,
          [transfer.id],
        );
        const userRow = await client.query(`SELECT phone_e164 FROM sika.users WHERE id = $1`, [userId]);
        await client.query(
          `INSERT INTO sika.notifications (user_id, channel, destination, template, variables)
           VALUES ($1, 'sms', $2, 'transfer_failed', $3::jsonb)`,
          [
            userId,
            (userRow.rows[0]?.phone_e164 as string | undefined) ?? '',
            JSON.stringify({
              reference: transfer.reference,
              amountMinor: amountMinor.toString(),
              reason: queryMsg,
            }),
          ],
        );
        return failed.rows[0]!;
      }

      // Still unknown/pending after retries: do NOT reverse; route to ops review queue
      const assessRes = await client.query(
        `INSERT INTO sika.risk_assessments (subject_type, subject_id, score, decision, signals)
         VALUES ('transfer', $1, 80, 'review', $2::jsonb)
         RETURNING id`,
        [
          transfer.id,
          JSON.stringify([
            {
              rule: 'disbursement_status_unknown',
              weight: 80,
              detail: `Query status '${queryStatus}' after ${maxQueryAttempts} attempts: ${queryMsg}`,
            },
          ]),
        ],
      );
      await client.query(`INSERT INTO sika.review_cases (assessment_id) VALUES ($1)`, [
        assessRes.rows[0]!.id,
      ]);
      return { ...transfer, routedToOpsReview: true, queryStatus };
    });
  }

  async getSignedQr(userId: string, livemode: boolean, amountMinor?: string) {
    this.assertLivemodeAllowed(livemode);
    const uRes = await this.pool.query(
      `SELECT id, full_name, phone_e164, sika_tag FROM sika.users WHERE id = $1`,
      [userId],
    );
    if (uRes.rowCount === 0) throw new NotFoundException('User not found');
    const u = uRes.rows[0]!;
    const payload = JSON.stringify({
      v: 1,
      userId: u.id,
      name: u.full_name,
      phone: u.phone_e164,
      tag: u.sika_tag ? `@${u.sika_tag as string}` : null,
      amountMinor: amountMinor ?? null,
      livemode,
    });
    const sig = signHmacSha256(payload, this.config.hashPepper);
    return { payload, sig };
  }

  verifySignedQr(payload: string, sig: string) {
    const ok = verifyHmacSha256(payload, this.config.hashPepper, sig);
    if (!ok) {
      throw new BadRequestException('Invalid or tampered QR signature');
    }
    return JSON.parse(payload) as Record<string, unknown>;
  }

  async createMoneyRequest(
    userId: string,
    livemode: boolean,
    input: { amountMinor: number | string; payerPhone?: string; note?: string },
  ) {
    this.assertLivemodeAllowed(livemode);
    const amountMinor = assertPositiveMinor(input.amountMinor, 'amountMinor');
    const payerPhone = input.payerPhone ? normalizeGhanaPhone(input.payerPhone) : null;

    return withTransaction(this.pool, async (client) => {
      const wallet = await this.ensureWallet(client, userId, livemode);
      const res = await client.query(
        `INSERT INTO sika.money_requests
           (requester_wallet_id, payer_phone_e164, amount_minor, currency, note)
         VALUES ($1, $2, $3, 'GHS', $4)
         RETURNING *`,
        [wallet.id, payerPhone, amountMinor.toString(), input.note ?? null],
      );
      return res.rows[0]!;
    });
  }

  async listBillers() {
    const res = await this.pool.query(
      `SELECT id, code, name, category, account_label FROM sika.billers WHERE active = true ORDER BY name`,
    );
    return res.rows;
  }

  async payBill(
    userId: string,
    livemode: boolean,
    idempotencyKey: string | undefined,
    input: { billerCode: string; customerAccount: string; amountMinor: number | string; pin: string },
  ) {
    this.assertLivemodeAllowed(livemode);
    this.requireIdempotencyKey(idempotencyKey);
    const amountMinor = assertPositiveMinor(input.amountMinor, 'amountMinor');
    await this.assertWalletPin(userId, input.pin);

    return withTransaction(this.pool, async (client) => {
      const bRes = await client.query(
        `SELECT * FROM sika.billers WHERE code = $1 AND active = true`,
        [input.billerCode],
      );
      if (bRes.rowCount === 0) throw new NotFoundException('Biller not found');
      const biller = bRes.rows[0]!;

      const wallet = await this.ensureWallet(client, userId, livemode);
      await this.enforceTierLimits(client, {
        walletId: wallet.id as string,
        ledgerAccountId: wallet.ledger_account_id as string,
        kycTier: wallet.kyc_tier as string,
        direction: 'out',
        amountMinor,
      });

      const ref = generateReference('BL');
      const token =
        biller.category === 'electricity'
          ? `${randomBytes(2).readUInt16BE(0)}-${randomBytes(2).readUInt16BE(0)}-${randomBytes(2).readUInt16BE(0)}`
          : null;

      const bpRes = await client.query(
        `INSERT INTO sika.bill_payments
           (reference, wallet_id, biller_id, customer_account, customer_name_resolved, amount_minor, currency, status, token, completed_at)
         VALUES ($1, $2, $3, $4, 'VERIFIED CUSTOMER', $5, 'GHS', 'succeeded', $6, now())
         RETURNING *`,
        [ref, wallet.id, biller.id, input.customerAccount, amountMinor.toString(), token],
      );
      const billPayment = bpRes.rows[0]!;

      const poolAcct = await this.ledger.ensureAccount(client, {
        ownerType: 'platform',
        ownerId: null,
        purpose: 'pool',
        currency: 'GHS',
        livemode,
        normalBalance: 'debit',
        allowNegative: true,
        name: `Platform pool (${livemode ? 'live' : 'test'} GHS)`,
      });

      await this.ledger.postJournal(client, {
        type: 'bill_payment',
        description: `Bill pay ${biller.name as string} (${ref})`,
        currency: 'GHS',
        livemode,
        sourceType: 'bill_payment',
        sourceId: billPayment.id as string,
        idempotencyKey: `bill:${billPayment.id as string}:pay`,
        lines: [
          { accountId: wallet.ledger_account_id as string, direction: 'debit', amountMinor },
          { accountId: poolAcct.id, direction: 'credit', amountMinor },
        ],
      });

      return billPayment;
    });
  }

  async createSusuGroup(
    userId: string,
    livemode: boolean,
    input: { name: string; contributionMinor: number | string; frequency?: 'weekly' | 'monthly' },
  ) {
    this.assertLivemodeAllowed(livemode);
    const contributionMinor = assertPositiveMinor(input.contributionMinor, 'contributionMinor');
    const frequency = input.frequency ?? 'weekly';

    return withTransaction(this.pool, async (client) => {
      const wallet = await this.ensureWallet(client, userId, livemode);
      const grpRes = await client.query(
        `INSERT INTO sika.susu_groups
           (name, created_by, contribution_minor, currency, frequency, status, starts_on)
         VALUES ($1, $2, $3, 'GHS', $4::sika.susu_frequency, 'active', CURRENT_DATE)
         RETURNING *`,
        [input.name.trim(), userId, contributionMinor.toString(), frequency],
      );
      const group = grpRes.rows[0]!;

      const potAcct = await this.ledger.ensureAccount(client, {
        ownerType: 'wallet',
        ownerId: group.id as string,
        purpose: 'susu_pot',
        currency: 'GHS',
        livemode,
        normalBalance: 'credit',
        allowNegative: false,
        name: `Susu pot ${group.name as string}`,
      });

      await client.query(
        `UPDATE sika.susu_groups SET pot_ledger_account_id = $1 WHERE id = $2`,
        [potAcct.id, group.id],
      );

      await client.query(
        `INSERT INTO sika.susu_members (group_id, user_id, wallet_id, payout_position)
         VALUES ($1, $2, $3, 1)`,
        [group.id, userId, wallet.id],
      );

      await client.query(
        `INSERT INTO sika.susu_cycles (group_id, cycle_number, due_date, recipient_user_id)
         VALUES ($1, 1, CURRENT_DATE + 7, $2)`,
        [group.id, userId],
      );

      return { ...group, pot_ledger_account_id: potAcct.id };
    });
  }

  async inviteSusuMember(groupId: string, livemode: boolean, phone: string) {
    this.assertLivemodeAllowed(livemode);
    const normalized = normalizeGhanaPhone(phone);

    return withTransaction(this.pool, async (client) => {
      const uRes = await client.query(
        `SELECT id FROM sika.users WHERE phone_e164 = $1`,
        [normalized],
      );
      if (uRes.rowCount === 0) throw new NotFoundException('User with that phone not found');
      const memberUserId = uRes.rows[0]!.id as string;
      const wallet = await this.ensureWallet(client, memberUserId, livemode);

      const posRes = await client.query(
        `SELECT COALESCE(MAX(payout_position), 0)::int + 1 AS next_pos
         FROM sika.susu_members WHERE group_id = $1`,
        [groupId],
      );
      const nextPos = posRes.rows[0]!.next_pos as number;

      await client.query(
        `INSERT INTO sika.susu_members (group_id, user_id, wallet_id, payout_position)
         VALUES ($1, $2, $3, $4)`,
        [groupId, memberUserId, wallet.id, nextPos],
      );
      return { groupId, userId: memberUserId, payoutPosition: nextPos };
    });
  }

  async contributeSusu(
    userId: string,
    groupId: string,
    livemode: boolean,
    idempotencyKey: string | undefined,
    pin: string,
  ) {
    this.assertLivemodeAllowed(livemode);
    this.requireIdempotencyKey(idempotencyKey);
    await this.assertWalletPin(userId, pin);

    return withTransaction(this.pool, async (client) => {
      const gRes = await client.query(`SELECT * FROM sika.susu_groups WHERE id = $1 FOR UPDATE`, [
        groupId,
      ]);
      if (gRes.rowCount === 0) throw new NotFoundException('Susu group not found');
      const group = gRes.rows[0]!;
      const contributionMinor = toMinorUnits(group.contribution_minor as string);

      const cRes = await client.query(
        `SELECT * FROM sika.susu_cycles
         WHERE group_id = $1 AND paid_out_at IS NULL
         ORDER BY cycle_number ASC LIMIT 1 FOR UPDATE`,
        [groupId],
      );
      if (cRes.rowCount === 0) throw new BadRequestException('No open susu cycle');
      const cycle = cRes.rows[0]!;

      const wallet = await this.ensureWallet(client, userId, livemode);
      await this.enforceTierLimits(client, {
        walletId: wallet.id as string,
        ledgerAccountId: wallet.ledger_account_id as string,
        kycTier: wallet.kyc_tier as string,
        direction: 'out',
        amountMinor: contributionMinor,
      });

      const contribRes = await client.query(
        `INSERT INTO sika.susu_contributions (cycle_id, user_id, amount_minor, paid_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (cycle_id, user_id) DO UPDATE SET paid_at = now()
         RETURNING *`,
        [cycle.id, userId, contributionMinor.toString()],
      );
      const contrib = contribRes.rows[0]!;

      await this.ledger.postJournal(client, {
        type: 'susu_contribution',
        description: `Susu contribution ${group.name as string} cycle ${cycle.cycle_number as number}`,
        currency: 'GHS',
        livemode,
        sourceType: 'susu_contribution',
        sourceId: contrib.id as string,
        idempotencyKey: `susu:${contrib.id as string}:in`,
        lines: [
          {
            accountId: wallet.ledger_account_id as string,
            direction: 'debit',
            amountMinor: contributionMinor,
          },
          {
            accountId: group.pot_ledger_account_id as string,
            direction: 'credit',
            amountMinor: contributionMinor,
          },
        ],
      });

      // Check if all active members have paid for this cycle -> automatic payout to turn recipient
      const membersRes = await client.query(
        `SELECT user_id, wallet_id, payout_position
         FROM sika.susu_members
         WHERE group_id = $1 AND left_at IS NULL
         ORDER BY payout_position ASC`,
        [groupId],
      );
      const paidRes = await client.query(
        `SELECT COUNT(*)::int AS paid_count FROM sika.susu_contributions WHERE cycle_id = $1 AND paid_at IS NOT NULL`,
        [cycle.id],
      );

      let autoPaidOut = false;
      if ((paidRes.rows[0]!.paid_count as number) >= membersRes.rows.length) {
        const totalPot = contributionMinor * BigInt(membersRes.rows.length);
        const recipientMember = membersRes.rows.find(
          (m) => m.user_id === cycle.recipient_user_id,
        )!;

        await this.ledger.postJournal(client, {
          type: 'susu_payout',
          description: `Susu payout ${group.name as string} cycle ${cycle.cycle_number as number}`,
          currency: 'GHS',
          livemode,
          sourceType: 'susu_cycle',
          sourceId: cycle.id as string,
          idempotencyKey: `susu_cycle:${cycle.id as string}:payout`,
          lines: [
            {
              accountId: group.pot_ledger_account_id as string,
              direction: 'debit',
              amountMinor: totalPot,
            },
            {
              accountId: (await this.ensureWallet(client, recipientMember.user_id as string, livemode))
                .ledger_account_id as string,
              direction: 'credit',
              amountMinor: totalPot,
            },
          ],
        });

        await client.query(`UPDATE sika.susu_cycles SET paid_out_at = now() WHERE id = $1`, [
          cycle.id,
        ]);

        // Advance to next rotating turn if there is a next member
        const nextCycleNum = (cycle.cycle_number as number) + 1;
        const nextMember = membersRes.rows[(nextCycleNum - 1) % membersRes.rows.length];
        if (nextMember) {
          await client.query(
            `INSERT INTO sika.susu_cycles (group_id, cycle_number, due_date, recipient_user_id)
             VALUES ($1, $2, CURRENT_DATE + 7, $3)
             ON CONFLICT (group_id, cycle_number) DO NOTHING`,
            [groupId, nextCycleNum, nextMember.user_id],
          );
        }
        autoPaidOut = true;
      }

      return { contribution: contrib, cycleNumber: cycle.cycle_number, autoPaidOut };
    });
  }

  async processSusuDueCycles(options?: { asOfDate?: string; graceDays?: number }) {
    const graceDays =
      options?.graceDays ?? Number(process.env.SUSU_GRACE_DAYS ?? 2);
    const asOfDateSql = options?.asOfDate ? `$1::date` : `(now() AT TIME ZONE 'Africa/Accra')::date`;
    const baseParams: unknown[] = options?.asOfDate ? [options.asOfDate] : [];

    return withTransaction(this.pool, async (client) => {
      const dueCycles = await client.query(
        `SELECT sc.*, sg.name AS group_name, sg.contribution_minor, sg.pot_ledger_account_id, sg.created_by,
                la.livemode
         FROM sika.susu_cycles sc
         JOIN sika.susu_groups sg ON sg.id = sc.group_id
         JOIN sika.ledger_accounts la ON la.id = sg.pot_ledger_account_id
         WHERE sc.paid_out_at IS NULL
           AND sc.due_date <= ${asOfDateSql}
           AND sg.status = 'active'
         ORDER BY sc.due_date ASC
         FOR UPDATE OF sc`,
        baseParams,
      );

      let remindersSent = 0;
      let cyclesPaidOut = 0;
      let owedRecorded = 0;

      for (const cycle of dueCycles.rows) {
        const membersRes = await client.query(
          `SELECT sm.user_id, sm.wallet_id, sm.payout_position, u.phone_e164, u.full_name
           FROM sika.susu_members sm
           JOIN sika.users u ON u.id = sm.user_id
           WHERE sm.group_id = $1 AND sm.left_at IS NULL
           ORDER BY sm.payout_position ASC`,
          [cycle.group_id],
        );

        const paidRes = await client.query(
          `SELECT user_id, amount_minor FROM sika.susu_contributions
           WHERE cycle_id = $1 AND paid_at IS NOT NULL`,
          [cycle.id],
        );
        const paidSet = new Set(paidRes.rows.map((r) => r.user_id as string));
        const unpaidMembers = membersRes.rows.filter((m) => !paidSet.has(m.user_id as string));

        // 1. Send SMS reminders on/after due date to unpaid members (deduped per cycle+user)
        for (const unpaid of unpaidMembers) {
          const alreadyReminded = await client.query(
            `SELECT 1 FROM sika.notifications
             WHERE user_id = $1 AND template = 'susu_reminder'
               AND variables->>'cycleId' = $2
             LIMIT 1`,
            [unpaid.user_id, cycle.id],
          );
          if (alreadyReminded.rowCount === 0) {
            await client.query(
              `INSERT INTO sika.notifications (user_id, channel, destination, template, variables)
               VALUES ($1, 'sms', $2, 'susu_reminder', $3::jsonb)`,
              [
                unpaid.user_id,
                unpaid.phone_e164,
                JSON.stringify({
                  groupId: cycle.group_id,
                  groupName: cycle.group_name,
                  cycleId: cycle.id,
                  cycleNumber: cycle.cycle_number,
                  amountMinor: String(cycle.contribution_minor),
                }),
              ],
            );
            remindersSent++;
          }
        }

        // 2. Check if grace period has elapsed: asOfDate >= due_date + graceDays
        const graceCheck = await client.query(
          `SELECT (${asOfDateSql} >= ($${baseParams.length + 1}::date + $${baseParams.length + 2}::int)) AS past_grace`,
          [...baseParams, cycle.due_date, graceDays],
        );
        if (!graceCheck.rows[0]?.past_grace) continue;

        // Record each missing contribution as owed (paid_at = NULL)
        for (const unpaid of unpaidMembers) {
          const ins = await client.query(
            `INSERT INTO sika.susu_contributions (cycle_id, user_id, amount_minor, paid_at)
             VALUES ($1, $2, $3, NULL)
             ON CONFLICT (cycle_id, user_id) DO NOTHING`,
            [cycle.id, unpaid.user_id, String(cycle.contribution_minor)],
          );
          if (ins.rowCount && ins.rowCount > 0) owedRecorded++;
        }

        // Pay out whatever was collected to that turn's recipient
        const collectedMinor = paidRes.rows.reduce(
          (sum, r) => sum + toMinorUnits(r.amount_minor as string),
          0n,
        );
        if (collectedMinor > 0n) {
          const recipientWallet = await this.ensureWallet(
            client,
            cycle.recipient_user_id as string,
            Boolean(cycle.livemode),
          );
          await this.ledger.postJournal(client, {
            type: 'susu_payout',
            description: `Susu payout ${cycle.group_name as string} cycle ${cycle.cycle_number as number} (after grace)`,
            currency: 'GHS',
            livemode: Boolean(cycle.livemode),
            sourceType: 'susu_cycle',
            sourceId: cycle.id as string,
            idempotencyKey: `susu_cycle:${cycle.id as string}:payout`,
            lines: [
              {
                accountId: cycle.pot_ledger_account_id as string,
                direction: 'debit',
                amountMinor: collectedMinor,
              },
              {
                accountId: recipientWallet.ledger_account_id as string,
                direction: 'credit',
                amountMinor: collectedMinor,
              },
            ],
          });
        }

        await client.query(`UPDATE sika.susu_cycles SET paid_out_at = now() WHERE id = $1`, [
          cycle.id,
        ]);

        const nextCycleNum = (cycle.cycle_number as number) + 1;
        const nextMember = membersRes.rows[(nextCycleNum - 1) % membersRes.rows.length];
        if (nextMember) {
          await client.query(
            `INSERT INTO sika.susu_cycles (group_id, cycle_number, due_date, recipient_user_id)
             VALUES ($1, $2, ($3::date + 7), $4)
             ON CONFLICT (group_id, cycle_number) DO NOTHING`,
            [cycle.group_id, nextCycleNum, cycle.due_date, nextMember.user_id],
          );
        }
        cyclesPaidOut++;
      }

      return { remindersSent, cyclesPaidOut, owedRecorded, graceDays };
    });
  }

  async getSusuGroup(groupId: string) {
    const gRes = await this.pool.query(`SELECT * FROM sika.susu_groups WHERE id = $1`, [groupId]);
    if (gRes.rowCount === 0) throw new NotFoundException('Susu group not found');
    const group = gRes.rows[0]!;

    const members = await this.pool.query(
      `SELECT sm.user_id, sm.payout_position, u.full_name, u.phone_e164
       FROM sika.susu_members sm
       JOIN sika.users u ON u.id = sm.user_id
       WHERE sm.group_id = $1 AND sm.left_at IS NULL
       ORDER BY sm.payout_position ASC`,
      [groupId],
    );
    const cycles = await this.pool.query(
      `SELECT * FROM sika.susu_cycles WHERE group_id = $1 ORDER BY cycle_number ASC`,
      [groupId],
    );
    const currentCycle = cycles.rows.find((c) => !c.paid_out_at) ?? cycles.rows[cycles.rows.length - 1];
    const contribs = currentCycle
      ? await this.pool.query(
          `SELECT user_id, amount_minor, paid_at FROM sika.susu_contributions
           WHERE cycle_id = $1 AND paid_at IS NOT NULL`,
          [currentCycle.id],
        )
      : { rows: [] };

    const owedRes = await this.pool.query(
      `SELECT sc.cycle_id, cy.cycle_number, sc.user_id, u.full_name, sc.amount_minor::text AS amount_minor
       FROM sika.susu_contributions sc
       JOIN sika.susu_cycles cy ON cy.id = sc.cycle_id
       JOIN sika.users u ON u.id = sc.user_id
       WHERE cy.group_id = $1 AND sc.paid_at IS NULL
       ORDER BY cy.cycle_number ASC, u.full_name ASC`,
      [groupId],
    );

    const owedByUser = new Map<string, bigint>();
    for (const row of owedRes.rows) {
      const prev = owedByUser.get(row.user_id as string) ?? 0n;
      owedByUser.set(row.user_id as string, prev + toMinorUnits(row.amount_minor as string));
    }

    const paidUserIds = new Set(contribs.rows.map((r) => r.user_id as string));
    return {
      group,
      currentCycle,
      members: members.rows.map((m) => ({
        ...m,
        hasPaidCurrentCycle: paidUserIds.has(m.user_id as string),
        owedMinor: (owedByUser.get(m.user_id as string) ?? 0n).toString(),
      })),
      owedContributions: owedRes.rows,
      cycles: cycles.rows,
    };
  }
}
