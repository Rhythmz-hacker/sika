export type CurrencyCode = 'GHS' | 'USD';

export type RailCode =
  | 'mtn_momo'
  | 'telecel_cash'
  | 'at_money'
  | 'card_visa'
  | 'card_mastercard'
  | 'bank_transfer'
  | 'sika_wallet';

export type PaymentStatus =
  | 'initiated'
  | 'requires_action'
  | 'pending'
  | 'succeeded'
  | 'failed'
  | 'expired'
  | 'reversed';

export type LedgerOwnerType =
  | 'organization'
  | 'wallet'
  | 'platform'
  | 'provider'
  | 'bank_pool';

export type LedgerPurpose =
  | 'available'
  | 'pending'
  | 'reserve'
  | 'fees_revenue'
  | 'provider_clearing'
  | 'pool'
  | 'suspense'
  | 'payout_clearing'
  | 'susu_pot';

export type EntryDirection = 'debit' | 'credit';
export type NormalSide = 'debit' | 'credit';

export type JournalType =
  | 'payment_capture'
  | 'payment_reversal'
  | 'refund'
  | 'fee'
  | 'settlement'
  | 'payout'
  | 'payout_return'
  | 'wallet_topup'
  | 'wallet_withdrawal'
  | 'p2p_transfer'
  | 'bill_payment'
  | 'susu_contribution'
  | 'susu_payout'
  | 'adjustment'
  | 'chargeback';

export type RiskDecision = 'approve' | 'review' | 'block';
export type OrgStatus = 'test_only' | 'in_review' | 'live' | 'restricted' | 'suspended' | 'closed';
export type PlatformRole = 'none' | 'support' | 'risk_analyst' | 'finance' | 'ops_admin' | 'super_admin';
