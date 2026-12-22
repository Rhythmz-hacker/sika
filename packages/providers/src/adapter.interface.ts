import type { CurrencyCode, RailCode } from '@sika/shared';

export interface AccountNameResolution {
  resolvedName: string;
  verified: boolean;
}

export interface InitiateCollectionInput {
  paymentReference: string;
  amountMinor: bigint;
  currency: CurrencyCode;
  rail: RailCode;
  payerPhoneE164?: string | null;
  cardToken?: string | null;
  description?: string | null;
}

export interface InitiateCollectionResult {
  providerReference: string;
  status: 'pending' | 'succeeded' | 'failed';
  providerStatusCode: string;
  providerMessage: string;
  latencyMs: number;
  costMinor: bigint;
}

export interface InitiateRefundInput {
  refundReference: string;
  originalProviderReference: string;
  amountMinor: bigint;
  currency: CurrencyCode;
  reason?: string | null;
}

export interface InitiateRefundResult {
  providerReference: string;
  status: 'succeeded' | 'pending' | 'failed';
  providerMessage: string;
}

export interface InitiateDisbursementInput {
  transferReference: string;
  amountMinor: bigint;
  currency: CurrencyCode;
  rail: RailCode;
  recipientPhoneE164: string;
  description?: string | null;
}

export interface InitiateDisbursementResult {
  providerReference: string;
  status: 'pending' | 'succeeded' | 'failed';
  providerStatusCode: string;
  providerMessage: string;
  latencyMs: number;
  costMinor: bigint;
}

export interface QueryTransactionResult {
  providerReference: string;
  status: 'pending' | 'succeeded' | 'failed' | 'unknown';
  amountMinor?: bigint;
  currency?: string;
  providerMessage?: string;
}

export interface ParsedCallback {
  providerReference: string;
  status: 'succeeded' | 'failed';
  amountMinor?: bigint;
  currency?: string;
  failureCode?: string;
  failureMessage?: string;
}

export interface PaymentProviderAdapter {
  readonly code: string;

  resolveAccountName(rail: RailCode, accountIdentifier: string): Promise<AccountNameResolution>;

  initiateCollection(input: InitiateCollectionInput): Promise<InitiateCollectionResult>;

  initiateDisbursement(input: InitiateDisbursementInput): Promise<InitiateDisbursementResult>;

  queryTransaction(providerReference: string): Promise<QueryTransactionResult>;

  initiateRefund(input: InitiateRefundInput): Promise<InitiateRefundResult>;

  verifyCallbackSignature(
    headers: Record<string, string | string[] | undefined>,
    rawBody: string,
    secret: string,
  ): boolean;

  parseCallback(body: Record<string, unknown>): ParsedCallback;
}
