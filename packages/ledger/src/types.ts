import type {
  CurrencyCode,
  EntryDirection,
  JournalType,
  LedgerOwnerType,
  LedgerPurpose,
  NormalSide,
} from '@sika/shared';

export interface LedgerAccount {
  id: string;
  ownerType: LedgerOwnerType;
  ownerId: string | null;
  purpose: LedgerPurpose;
  currency: CurrencyCode;
  livemode: boolean;
  normalBalance: NormalSide;
  allowNegative: boolean;
  name: string;
  createdAt: Date;
}

export interface EnsureAccountInput {
  ownerType: LedgerOwnerType;
  ownerId?: string | null;
  purpose: LedgerPurpose;
  currency: CurrencyCode;
  livemode: boolean;
  normalBalance: NormalSide;
  allowNegative?: boolean;
  name: string;
}

export interface JournalLineInput {
  accountId: string;
  direction: EntryDirection;
  amountMinor: bigint;
}

export interface PostJournalInput {
  type: JournalType;
  description: string;
  currency: CurrencyCode;
  livemode: boolean;
  sourceType: string;
  sourceId: string;
  idempotencyKey: string;
  reversesId?: string | null;
  effectiveAt?: Date;
  lines: JournalLineInput[];
}

export interface PostedJournal {
  id: string;
  type: JournalType;
  description: string;
  currency: CurrencyCode;
  livemode: boolean;
  sourceType: string;
  sourceId: string;
  idempotencyKey: string;
  reversesId: string | null;
  postedAt: Date;
  idempotentReplay: boolean;
}

export interface AccountBalance {
  accountId: string;
  balanceMinor: bigint;
  heldMinor: bigint;
  availableMinor: bigint;
}

export interface PlaceHoldInput {
  accountId: string;
  amountMinor: bigint;
  reason: string;
  sourceType: string;
  sourceId: string;
}

export interface FundHold {
  id: string;
  accountId: string;
  amountMinor: bigint;
  reason: string;
  sourceType: string;
  sourceId: string;
  createdAt: Date;
  releasedAt: Date | null;
}
