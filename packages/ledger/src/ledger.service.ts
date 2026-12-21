import type pg from 'pg';
import { assertPositiveMinor, toMinorUnits } from '@sika/shared';
import type {
  AccountBalance,
  EnsureAccountInput,
  FundHold,
  LedgerAccount,
  PlaceHoldInput,
  PostedJournal,
  PostJournalInput,
} from './types.js';

export class LedgerError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'UNBALANCED_JOURNAL'
      | 'INSUFFICIENT_FUNDS'
      | 'CURRENCY_OR_MODE_MISMATCH'
      | 'ACCOUNT_NOT_FOUND'
      | 'JOURNAL_NOT_FOUND'
      | 'ALREADY_REVERSED'
      | 'HOLD_NOT_FOUND',
  ) {
    super(message);
    this.name = 'LedgerError';
  }
}

function mapAccount(row: Record<string, unknown>): LedgerAccount {
  return {
    id: row.id as string,
    ownerType: row.owner_type as LedgerAccount['ownerType'],
    ownerId: (row.owner_id as string | null) ?? null,
    purpose: row.purpose as LedgerAccount['purpose'],
    currency: row.currency as LedgerAccount['currency'],
    livemode: row.livemode as boolean,
    normalBalance: row.normal_balance as LedgerAccount['normalBalance'],
    allowNegative: row.allow_negative as boolean,
    name: row.name as string,
    createdAt: row.created_at as Date,
  };
}

export class LedgerService {
  /**
   * Idempotently creates or retrieves a ledger account and initializes its balance row.
   */
  async ensureAccount(client: pg.PoolClient, input: EnsureAccountInput): Promise<LedgerAccount> {
    const ownerId = input.ownerId ?? null;
    await client.query(
      `INSERT INTO ledger_accounts
         (owner_type, owner_id, purpose, currency, livemode, normal_balance, allow_negative, name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (owner_type, COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid), purpose, currency, livemode)
       DO NOTHING`,
      [
        input.ownerType,
        ownerId,
        input.purpose,
        input.currency,
        input.livemode,
        input.normalBalance,
        input.allowNegative ?? false,
        input.name,
      ],
    );

    const res = await client.query(
      `SELECT * FROM ledger_accounts
       WHERE owner_type = $1
         AND COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE($2::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
         AND purpose = $3
         AND currency = $4
         AND livemode = $5`,
      [input.ownerType, ownerId, input.purpose, input.currency, input.livemode],
    );

    const account = mapAccount(res.rows[0]!);
    await client.query(
      `INSERT INTO ledger_balances (account_id, balance_minor, version)
       VALUES ($1, 0, 0)
       ON CONFLICT (account_id) DO NOTHING`,
      [account.id],
    );
    return account;
  }

  /**
   * Returns current posted, held, and available balances for an account.
   */
  async getBalance(client: pg.PoolClient, accountId: string): Promise<AccountBalance> {
    const res = await client.query(
      `SELECT account_id, balance_minor, held_minor, available_minor
       FROM account_available_balances
       WHERE account_id = $1`,
      [accountId],
    );
    if (res.rowCount === 0) {
      throw new LedgerError(`Ledger account ${accountId} not found`, 'ACCOUNT_NOT_FOUND');
    }
    const row = res.rows[0]!;
    return {
      accountId: row.account_id as string,
      balanceMinor: toMinorUnits(row.balance_minor as string),
      heldMinor: toMinorUnits(row.held_minor as string),
      availableMinor: toMinorUnits(row.available_minor as string),
    };
  }

  /**
   * Posts a balanced double-entry journal inside the caller's transaction.
   * Idempotent by `idempotencyKey`. Respects `fund_holds` via `available_minor` checks.
   */
  async postJournal(client: pg.PoolClient, input: PostJournalInput): Promise<PostedJournal> {
    if (input.lines.length < 2) {
      throw new LedgerError('Journal must have at least 2 lines', 'UNBALANCED_JOURNAL');
    }

    let totalDebits = 0n;
    let totalCredits = 0n;
    for (const line of input.lines) {
      const amt = assertPositiveMinor(line.amountMinor, 'line.amountMinor');
      if (line.direction === 'debit') totalDebits += amt;
      else totalCredits += amt;
    }

    if (totalDebits !== totalCredits) {
      throw new LedgerError(
        `Journal is unbalanced: debits=${totalDebits} credits=${totalCredits}`,
        'UNBALANCED_JOURNAL',
      );
    }

    // Idempotency check
    const existing = await client.query(
      `SELECT * FROM ledger_transactions WHERE idempotency_key = $1`,
      [input.idempotencyKey],
    );
    if (existing.rowCount && existing.rowCount > 0) {
      const row = existing.rows[0]!;
      return {
        id: row.id as string,
        type: row.type as PostedJournal['type'],
        description: row.description as string,
        currency: row.currency as PostedJournal['currency'],
        livemode: row.livemode as boolean,
        sourceType: row.source_type as string,
        sourceId: row.source_id as string,
        idempotencyKey: row.idempotency_key as string,
        reversesId: (row.reverses_id as string | null) ?? null,
        postedAt: row.posted_at as Date,
        idempotentReplay: true,
      };
    }

    // Lock all involved accounts in deterministic order to prevent deadlocks
    const uniqueAccountIds = [...new Set(input.lines.map((l) => l.accountId))].sort();
    for (const acctId of uniqueAccountIds) {
      await client.query(
        `INSERT INTO ledger_balances (account_id, balance_minor, version)
         VALUES ($1, 0, 0)
         ON CONFLICT (account_id) DO NOTHING`,
        [acctId],
      );
    }

    const acctRes = await client.query(
      `SELECT a.id, a.currency, a.livemode, a.normal_balance, a.allow_negative, a.name,
              b.balance_minor
       FROM ledger_accounts a
       JOIN ledger_balances b ON b.account_id = a.id
       WHERE a.id = ANY($1::uuid[])
       ORDER BY a.id
       FOR UPDATE OF b`,
      [uniqueAccountIds],
    );

    if (acctRes.rowCount !== uniqueAccountIds.length) {
      throw new LedgerError('One or more ledger accounts do not exist', 'ACCOUNT_NOT_FOUND');
    }

    const holdsRes = await client.query(
      `SELECT account_id, COALESCE(SUM(amount_minor), 0) AS held_minor
       FROM fund_holds
       WHERE account_id = ANY($1::uuid[]) AND released_at IS NULL
       GROUP BY account_id`,
      [uniqueAccountIds],
    );
    const holdsByAccount = new Map<string, bigint>();
    for (const row of holdsRes.rows) {
      holdsByAccount.set(row.account_id as string, toMinorUnits(row.held_minor as string));
    }

    const accountsById = new Map<
      string,
      {
        currency: string;
        livemode: boolean;
        normalBalance: string;
        allowNegative: boolean;
        name: string;
        balanceMinor: bigint;
      }
    >();

    for (const row of acctRes.rows) {
      if (row.currency !== input.currency || row.livemode !== input.livemode) {
        throw new LedgerError(
          `Account "${row.name}" (${row.currency}, live=${row.livemode}) does not match journal (${input.currency}, live=${input.livemode})`,
          'CURRENCY_OR_MODE_MISMATCH',
        );
      }
      accountsById.set(row.id as string, {
        currency: row.currency as string,
        livemode: row.livemode as boolean,
        normalBalance: row.normal_balance as string,
        allowNegative: row.allow_negative as boolean,
        name: row.name as string,
        balanceMinor: toMinorUnits(row.balance_minor as string),
      });
    }

    // Compute net delta per account to enforce available_minor (balance - holds) before writing
    const netDeltaByAccount = new Map<string, bigint>();
    for (const line of input.lines) {
      const acct = accountsById.get(line.accountId)!;
      const amt = toMinorUnits(line.amountMinor);
      const signed = line.direction === acct.normalBalance ? amt : -amt;
      netDeltaByAccount.set(line.accountId, (netDeltaByAccount.get(line.accountId) ?? 0n) + signed);
    }

    for (const [accountId, delta] of netDeltaByAccount.entries()) {
      const acct = accountsById.get(accountId)!;
      if (!acct.allowNegative && delta < 0n) {
        const held = holdsByAccount.get(accountId) ?? 0n;
        const projectedAvailable = acct.balanceMinor + delta - held;
        if (projectedAvailable < 0n) {
          throw new LedgerError(
            `Insufficient available funds in "${acct.name}": available=${acct.balanceMinor - held}, delta=${delta}`,
            'INSUFFICIENT_FUNDS',
          );
        }
      }
    }

    // Insert transaction header
    const txnRes = await client.query(
      `INSERT INTO ledger_transactions
         (type, description, currency, livemode, source_type, source_id, idempotency_key, reverses_id, effective_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9, now()))
       RETURNING *`,
      [
        input.type,
        input.description,
        input.currency,
        input.livemode,
        input.sourceType,
        input.sourceId,
        input.idempotencyKey,
        input.reversesId ?? null,
        input.effectiveAt ?? null,
      ],
    );
    const txn = txnRes.rows[0]!;

    // Insert entries
    for (const line of input.lines) {
      await client.query(
        `INSERT INTO ledger_entries (transaction_id, account_id, direction, amount_minor)
         VALUES ($1, $2, $3, $4)`,
        [txn.id, line.accountId, line.direction, line.amountMinor.toString()],
      );
    }

    return {
      id: txn.id as string,
      type: txn.type as PostedJournal['type'],
      description: txn.description as string,
      currency: txn.currency as PostedJournal['currency'],
      livemode: txn.livemode as boolean,
      sourceType: txn.source_type as string,
      sourceId: txn.source_id as string,
      idempotencyKey: txn.idempotency_key as string,
      reversesId: (txn.reverses_id as string | null) ?? null,
      postedAt: txn.posted_at as Date,
      idempotentReplay: false,
    };
  }

  /**
   * Reverses an existing journal by flipping debits and credits.
   * DB UNIQUE constraint on `reverses_id` prevents double-reversal.
   */
  async reverseJournal(
    client: pg.PoolClient,
    params: {
      originalTransactionId: string;
      idempotencyKey: string;
      description?: string;
      type?: PostJournalInput['type'];
    },
  ): Promise<PostedJournal> {
    const origRes = await client.query(
      `SELECT * FROM ledger_transactions WHERE id = $1`,
      [params.originalTransactionId],
    );
    if (origRes.rowCount === 0) {
      throw new LedgerError(`Journal ${params.originalTransactionId} not found`, 'JOURNAL_NOT_FOUND');
    }
    const orig = origRes.rows[0]!;

    const alreadyReversed = await client.query(
      `SELECT id FROM ledger_transactions WHERE reverses_id = $1`,
      [params.originalTransactionId],
    );
    if (alreadyReversed.rowCount && alreadyReversed.rowCount > 0) {
      // Check if it's an idempotent replay with the same key
      const sameKey = await client.query(
        `SELECT id FROM ledger_transactions WHERE idempotency_key = $1`,
        [params.idempotencyKey],
      );
      if (!sameKey.rowCount || sameKey.rowCount === 0) {
        throw new LedgerError(
          `Journal ${params.originalTransactionId} was already reversed`,
          'ALREADY_REVERSED',
        );
      }
    }

    const entriesRes = await client.query(
      `SELECT account_id, direction, amount_minor FROM ledger_entries WHERE transaction_id = $1 ORDER BY id`,
      [params.originalTransactionId],
    );

    return this.postJournal(client, {
      type: params.type ?? 'payment_reversal',
      description: params.description ?? `Reversal of ${orig.description as string}`,
      currency: orig.currency as PostJournalInput['currency'],
      livemode: orig.livemode as boolean,
      sourceType: orig.source_type as string,
      sourceId: orig.source_id as string,
      idempotencyKey: params.idempotencyKey,
      reversesId: params.originalTransactionId,
      lines: entriesRes.rows.map((e) => ({
        accountId: e.account_id as string,
        direction: e.direction === 'debit' ? 'credit' : 'debit',
        amountMinor: toMinorUnits(e.amount_minor as string),
      })),
    });
  }

  /**
   * Places a hold on an account after locking its balance and verifying available funds.
   */
  async placeHold(client: pg.PoolClient, input: PlaceHoldInput): Promise<FundHold> {
    const amount = assertPositiveMinor(input.amountMinor, 'hold.amountMinor');

    const balRes = await client.query(
      `SELECT a.allow_negative, a.name, b.balance_minor
       FROM ledger_accounts a
       JOIN ledger_balances b ON b.account_id = a.id
       WHERE a.id = $1
       FOR UPDATE OF b`,
      [input.accountId],
    );
    if (balRes.rowCount === 0) {
      throw new LedgerError(`Ledger account ${input.accountId} not found`, 'ACCOUNT_NOT_FOUND');
    }

    const acct = balRes.rows[0]!;
    const holdsRes = await client.query(
      `SELECT COALESCE(SUM(amount_minor), 0) AS held_minor
       FROM fund_holds WHERE account_id = $1 AND released_at IS NULL`,
      [input.accountId],
    );
    const balance = toMinorUnits(acct.balance_minor as string);
    const held = toMinorUnits(holdsRes.rows[0]!.held_minor as string);
    const available = balance - held;

    if (!acct.allow_negative && available < amount) {
      throw new LedgerError(
        `Insufficient available funds to hold in "${acct.name}": available=${available}, requested=${amount}`,
        'INSUFFICIENT_FUNDS',
      );
    }

    const res = await client.query(
      `INSERT INTO fund_holds (account_id, amount_minor, reason, source_type, source_id)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [input.accountId, amount.toString(), input.reason, input.sourceType, input.sourceId],
    );
    const row = res.rows[0]!;
    return {
      id: row.id as string,
      accountId: row.account_id as string,
      amountMinor: toMinorUnits(row.amount_minor as string),
      reason: row.reason as string,
      sourceType: row.source_type as string,
      sourceId: row.source_id as string,
      createdAt: row.created_at as Date,
      releasedAt: (row.released_at as Date | null) ?? null,
    };
  }

  async releaseHold(client: pg.PoolClient, holdId: string): Promise<void> {
    const res = await client.query(
      `UPDATE fund_holds SET released_at = now()
       WHERE id = $1 AND released_at IS NULL
       RETURNING id`,
      [holdId],
    );
    if (res.rowCount === 0) {
      throw new LedgerError(`Active hold ${holdId} not found`, 'HOLD_NOT_FOUND');
    }
  }
}
