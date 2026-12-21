import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { createPool, LedgerError, LedgerService, withTransaction } from '../index.js';

const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://sika:sika_dev_password@localhost:5432/sika';

describe('LedgerService (Postgres integration)', () => {
  let pool: pg.Pool;
  const ledger = new LedgerService();

  beforeAll(async () => {
    pool = createPool(DATABASE_URL);
    // Verify DB connectivity
    await pool.query('SELECT 1');
  });

  afterAll(async () => {
    await pool.end();
  });

  it('ensureAccount creates ledger_balances row at 0 in the same transaction', async () => {
    const orgId = randomUUID();
    await withTransaction(pool, async (client) => {
      const acct = await ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: orgId,
        purpose: 'available',
        currency: 'GHS',
        livemode: false,
        normalBalance: 'credit',
        allowNegative: false,
        name: `Zero Balance Check ${orgId}`,
      });

      const balRow = await client.query(
        'SELECT balance_minor, version FROM ledger_balances WHERE account_id = $1',
        [acct.id],
      );
      expect(balRow.rowCount).toBe(1);
      expect(balRow.rows[0]!.balance_minor).toBe('0');
      expect(balRow.rows[0]!.version).toBe('0');
    });
  });

  it('has platform and pool ledger accounts seeded for both livemode=true and livemode=false', async () => {
    const res = await pool.query(
      `SELECT owner_type, purpose, currency, livemode
       FROM sika.ledger_accounts
       WHERE owner_type IN ('bank_pool', 'platform')
         AND currency = 'GHS'
       ORDER BY owner_type, purpose, livemode`,
    );
    const keys = res.rows.map((r) => `${r.owner_type}:${r.purpose}:${r.livemode}`);
    expect(keys).toContain('bank_pool:pool:false');
    expect(keys).toContain('bank_pool:pool:true');
    expect(keys).toContain('platform:fees_revenue:false');
    expect(keys).toContain('platform:fees_revenue:true');
  });

  it('creates accounts idempotently and posts a balanced payment capture with idempotent replay', async () => {
    const orgId = randomUUID();
    const paymentId = randomUUID();
    const idemKey = `test:capture:${paymentId}`;

    const result = await withTransaction(pool, async (client) => {
      const clearing = await ledger.ensureAccount(client, {
        ownerType: 'provider',
        ownerId: randomUUID(),
        purpose: 'provider_clearing',
        currency: 'GHS',
        livemode: false,
        normalBalance: 'debit',
        allowNegative: true,
        name: `Test Clearing ${orgId}`,
      });
      const merchantAvail = await ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: orgId,
        purpose: 'available',
        currency: 'GHS',
        livemode: false,
        normalBalance: 'credit',
        allowNegative: false,
        name: `Merchant Available ${orgId}`,
      });
      const platformFee = await ledger.ensureAccount(client, {
        ownerType: 'platform',
        ownerId: null,
        purpose: 'fees_revenue',
        currency: 'GHS',
        livemode: false,
        normalBalance: 'credit',
        allowNegative: false,
        name: 'Sandbox Platform Fees Revenue (GHS)',
      });

      const feeBefore = await ledger.getBalance(client, platformFee.id);

      // Gross ₵100.00 (10000), Fee ₵1.95 (195), Net ₵98.05 (9805)
      const first = await ledger.postJournal(client, {
        type: 'payment_capture',
        description: 'Capture SK-TEST-0001',
        currency: 'GHS',
        livemode: false,
        sourceType: 'payment',
        sourceId: paymentId,
        idempotencyKey: idemKey,
        lines: [
          { accountId: clearing.id, direction: 'debit', amountMinor: 10000n },
          { accountId: merchantAvail.id, direction: 'credit', amountMinor: 9805n },
          { accountId: platformFee.id, direction: 'credit', amountMinor: 195n },
        ],
      });

      // Replay with same idempotency key
      const second = await ledger.postJournal(client, {
        type: 'payment_capture',
        description: 'Capture SK-TEST-0001',
        currency: 'GHS',
        livemode: false,
        sourceType: 'payment',
        sourceId: paymentId,
        idempotencyKey: idemKey,
        lines: [
          { accountId: clearing.id, direction: 'debit', amountMinor: 10000n },
          { accountId: merchantAvail.id, direction: 'credit', amountMinor: 9805n },
          { accountId: platformFee.id, direction: 'credit', amountMinor: 195n },
        ],
      });

      const merchantBal = await ledger.getBalance(client, merchantAvail.id);
      const clearingBal = await ledger.getBalance(client, clearing.id);
      const feeAfter = await ledger.getBalance(client, platformFee.id);

      return { first, second, merchantBal, clearingBal, feeBefore, feeAfter };
    });

    expect(result.first.idempotentReplay).toBe(false);
    expect(result.second.idempotentReplay).toBe(true);
    expect(result.second.id).toBe(result.first.id);
    expect(result.merchantBal.balanceMinor).toBe(9805n);
    expect(result.merchantBal.availableMinor).toBe(9805n);
    expect(result.clearingBal.balanceMinor).toBe(10000n);
    expect(result.feeAfter.balanceMinor - result.feeBefore.balanceMinor).toBe(195n);
  });

  it('rejects unbalanced journals, currency/livemode mismatches, and overdrafts', async () => {
    await withTransaction(pool, async (client) => {
      const a = await ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: randomUUID(),
        purpose: 'available',
        currency: 'GHS',
        livemode: false,
        normalBalance: 'credit',
        allowNegative: false,
        name: 'Acct A',
      });
      const b = await ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: randomUUID(),
        purpose: 'available',
        currency: 'GHS',
        livemode: false,
        normalBalance: 'credit',
        allowNegative: false,
        name: 'Acct B',
      });
      const usdAcct = await ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: randomUUID(),
        purpose: 'available',
        currency: 'USD',
        livemode: false,
        normalBalance: 'credit',
        allowNegative: false,
        name: 'Acct USD',
      });

      await expect(
        ledger.postJournal(client, {
          type: 'adjustment',
          description: 'Unbalanced',
          currency: 'GHS',
          livemode: false,
          sourceType: 'test',
          sourceId: randomUUID(),
          idempotencyKey: `unbal:${randomUUID()}`,
          lines: [
            { accountId: a.id, direction: 'debit', amountMinor: 500n },
            { accountId: b.id, direction: 'credit', amountMinor: 400n },
          ],
        }),
      ).rejects.toMatchObject({ code: 'UNBALANCED_JOURNAL' });

      await expect(
        ledger.postJournal(client, {
          type: 'adjustment',
          description: 'Currency mismatch',
          currency: 'GHS',
          livemode: false,
          sourceType: 'test',
          sourceId: randomUUID(),
          idempotencyKey: `curr:${randomUUID()}`,
          lines: [
            { accountId: a.id, direction: 'debit', amountMinor: 500n },
            { accountId: usdAcct.id, direction: 'credit', amountMinor: 500n },
          ],
        }),
      ).rejects.toMatchObject({ code: 'CURRENCY_OR_MODE_MISMATCH' });

      await expect(
        ledger.postJournal(client, {
          type: 'payout',
          description: 'Overdraft',
          currency: 'GHS',
          livemode: false,
          sourceType: 'payout',
          sourceId: randomUUID(),
          idempotencyKey: `od:${randomUUID()}`,
          lines: [
            { accountId: a.id, direction: 'debit', amountMinor: 500n },
            { accountId: b.id, direction: 'credit', amountMinor: 500n },
          ],
        }),
      ).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
    });
  });

  it('enforces fund holds and allows spending after hold release', async () => {
    const orgId = randomUUID();
    const { merchantId, sinkId } = await withTransaction(pool, async (client) => {
      const source = await ledger.ensureAccount(client, {
        ownerType: 'provider',
        ownerId: randomUUID(),
        purpose: 'provider_clearing',
        currency: 'GHS',
        livemode: false,
        normalBalance: 'debit',
        allowNegative: true,
        name: `Hold Clearing ${orgId}`,
      });
      const merchant = await ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: orgId,
        purpose: 'available',
        currency: 'GHS',
        livemode: false,
        normalBalance: 'credit',
        allowNegative: false,
        name: `Hold Merchant ${orgId}`,
      });
      const sink = await ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: randomUUID(),
        purpose: 'payout_clearing',
        currency: 'GHS',
        livemode: false,
        normalBalance: 'credit',
        allowNegative: true,
        name: `Payout Sink ${orgId}`,
      });

      await ledger.postJournal(client, {
        type: 'payment_capture',
        description: 'Fund merchant ₵50.00',
        currency: 'GHS',
        livemode: false,
        sourceType: 'payment',
        sourceId: randomUUID(),
        idempotencyKey: `hold-fund:${orgId}`,
        lines: [
          { accountId: source.id, direction: 'debit', amountMinor: 5000n },
          { accountId: merchant.id, direction: 'credit', amountMinor: 5000n },
        ],
      });

      return { merchantId: merchant.id, sinkId: sink.id };
    });

    const hold = await withTransaction(pool, (client) =>
      ledger.placeHold(client, {
        accountId: merchantId,
        amountMinor: 3000n,
        reason: 'Pending dispute',
        sourceType: 'dispute',
        sourceId: randomUUID(),
      }),
    );

    // Available is 2000n; trying to debit 2500n must fail
    await expect(
      withTransaction(pool, (client) =>
        ledger.postJournal(client, {
          type: 'payout',
          description: 'Exceeds available',
          currency: 'GHS',
          livemode: false,
          sourceType: 'payout',
          sourceId: randomUUID(),
          idempotencyKey: `hold-fail:${orgId}`,
          lines: [
            { accountId: merchantId, direction: 'debit', amountMinor: 2500n },
            { accountId: sinkId, direction: 'credit', amountMinor: 2500n },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });

    // Release hold -> now 2500n debit succeeds
    await withTransaction(pool, async (client) => {
      await ledger.releaseHold(client, hold.id);
      await ledger.postJournal(client, {
        type: 'payout',
        description: 'After hold release',
        currency: 'GHS',
        livemode: false,
        sourceType: 'payout',
        sourceId: randomUUID(),
        idempotencyKey: `hold-pass:${orgId}`,
        lines: [
          { accountId: merchantId, direction: 'debit', amountMinor: 2500n },
          { accountId: sinkId, direction: 'credit', amountMinor: 2500n },
        ],
      });
    });

    const finalBal = await withTransaction(pool, (client) => ledger.getBalance(client, merchantId));
    expect(finalBal.balanceMinor).toBe(2500n);
    expect(finalBal.heldMinor).toBe(0n);
    expect(finalBal.availableMinor).toBe(2500n);
  });

  it('reverses a journal once and blocks double reversal', async () => {
    const orgId = randomUUID();
    const { txnId, merchantId } = await withTransaction(pool, async (client) => {
      const clearing = await ledger.ensureAccount(client, {
        ownerType: 'provider',
        ownerId: randomUUID(),
        purpose: 'provider_clearing',
        currency: 'GHS',
        livemode: false,
        normalBalance: 'debit',
        allowNegative: true,
        name: `Rev Clearing ${orgId}`,
      });
      const merchant = await ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: orgId,
        purpose: 'available',
        currency: 'GHS',
        livemode: false,
        normalBalance: 'credit',
        allowNegative: false,
        name: `Rev Merchant ${orgId}`,
      });

      const txn = await ledger.postJournal(client, {
        type: 'payment_capture',
        description: 'Original capture',
        currency: 'GHS',
        livemode: false,
        sourceType: 'payment',
        sourceId: randomUUID(),
        idempotencyKey: `rev-orig:${orgId}`,
        lines: [
          { accountId: clearing.id, direction: 'debit', amountMinor: 4000n },
          { accountId: merchant.id, direction: 'credit', amountMinor: 4000n },
        ],
      });

      return { txnId: txn.id, merchantId: merchant.id };
    });

    await withTransaction(pool, (client) =>
      ledger.reverseJournal(client, {
        originalTransactionId: txnId,
        idempotencyKey: `rev-1:${orgId}`,
      }),
    );

    const bal = await withTransaction(pool, (client) => ledger.getBalance(client, merchantId));
    expect(bal.balanceMinor).toBe(0n);

    await expect(
      withTransaction(pool, (client) =>
        ledger.reverseJournal(client, {
          originalTransactionId: txnId,
          idempotencyKey: `rev-2:${orgId}`,
        }),
      ),
    ).rejects.toMatchObject({ code: 'ALREADY_REVERSED' });
  });

  it('prevents concurrent double-spend via row-level locking', async () => {
    const orgId = randomUUID();
    const { merchantId, sinkId } = await withTransaction(pool, async (client) => {
      const clearing = await ledger.ensureAccount(client, {
        ownerType: 'provider',
        ownerId: randomUUID(),
        purpose: 'provider_clearing',
        currency: 'GHS',
        livemode: false,
        normalBalance: 'debit',
        allowNegative: true,
        name: `Race Clearing ${orgId}`,
      });
      const merchant = await ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: orgId,
        purpose: 'available',
        currency: 'GHS',
        livemode: false,
        normalBalance: 'credit',
        allowNegative: false,
        name: `Race Merchant ${orgId}`,
      });
      const sink = await ledger.ensureAccount(client, {
        ownerType: 'organization',
        ownerId: randomUUID(),
        purpose: 'payout_clearing',
        currency: 'GHS',
        livemode: false,
        normalBalance: 'credit',
        allowNegative: true,
        name: `Race Sink ${orgId}`,
      });

      await ledger.postJournal(client, {
        type: 'payment_capture',
        description: 'Fund ₵100.00',
        currency: 'GHS',
        livemode: false,
        sourceType: 'payment',
        sourceId: randomUUID(),
        idempotencyKey: `race-fund:${orgId}`,
        lines: [
          { accountId: clearing.id, direction: 'debit', amountMinor: 10000n },
          { accountId: merchant.id, direction: 'credit', amountMinor: 10000n },
        ],
      });

      return { merchantId: merchant.id, sinkId: sink.id };
    });

    const results = await Promise.allSettled([
      withTransaction(pool, (client) =>
        ledger.postJournal(client, {
          type: 'payout',
          description: 'Concurrent payout 1',
          currency: 'GHS',
          livemode: false,
          sourceType: 'payout',
          sourceId: randomUUID(),
          idempotencyKey: `race-p1:${orgId}`,
          lines: [
            { accountId: merchantId, direction: 'debit', amountMinor: 6000n },
            { accountId: sinkId, direction: 'credit', amountMinor: 6000n },
          ],
        }),
      ),
      withTransaction(pool, (client) =>
        ledger.postJournal(client, {
          type: 'payout',
          description: 'Concurrent payout 2',
          currency: 'GHS',
          livemode: false,
          sourceType: 'payout',
          sourceId: randomUUID(),
          idempotencyKey: `race-p2:${orgId}`,
          lines: [
            { accountId: merchantId, direction: 'debit', amountMinor: 6000n },
            { accountId: sinkId, direction: 'credit', amountMinor: 6000n },
          ],
        }),
      ),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(LedgerError);
    expect(((rejected[0] as PromiseRejectedResult).reason as LedgerError).code).toBe('INSUFFICIENT_FUNDS');

    const finalBal = await withTransaction(pool, (client) => ledger.getBalance(client, merchantId));
    expect(finalBal.balanceMinor).toBe(4000n);
  });
});
