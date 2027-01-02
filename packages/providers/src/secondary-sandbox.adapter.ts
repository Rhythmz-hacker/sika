import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { RailCode } from '@sika/shared';
import type {
  AccountNameResolution,
  InitiateCollectionInput,
  InitiateCollectionResult,
  InitiateDisbursementInput,
  InitiateDisbursementResult,
  InitiateRefundInput,
  InitiateRefundResult,
  ParsedCallback,
  PaymentProviderAdapter,
  QueryTransactionResult,
} from './adapter.interface.js';

/**
 * Second sandbox provider adapter used to test weighted routing, circuit breakers,
 * and safe failover in test mode.
 */
export class SecondarySandboxAdapter implements PaymentProviderAdapter {
  readonly code = 'sandbox_secondary';

  constructor(private readonly callbackSecret = 'sika-dev-sandbox-callback-secret') {}

  async resolveAccountName(rail: RailCode, accountIdentifier: string): Promise<AccountNameResolution> {
    if (rail.startsWith('card_')) {
      return { resolvedName: 'Cardholder', verified: true };
    }
    return { resolvedName: `Secondary (${accountIdentifier.slice(-4)})`, verified: true };
  }

  async initiateCollection(input: InitiateCollectionInput): Promise<InitiateCollectionResult> {
    const started = Date.now();
    const providerReference = `SBX2-${randomUUID()}`;
    return {
      providerReference,
      status: 'pending',
      providerStatusCode: 'PENDING',
      providerMessage: `Secondary sandbox prompt sent for ${input.paymentReference}`,
      latencyMs: Math.max(1, Date.now() - started),
      costMinor: 0n,
    };
  }

  async initiateDisbursement(input: InitiateDisbursementInput): Promise<InitiateDisbursementResult> {
    const started = Date.now();
    return {
      providerReference: `SBX2-PAY-${randomUUID()}`,
      status: 'pending',
      providerStatusCode: 'PENDING',
      providerMessage: `Secondary disbursement queued for ${input.transferReference}`,
      latencyMs: Math.max(1, Date.now() - started),
      costMinor: 0n,
    };
  }

  async queryTransaction(providerReference: string): Promise<QueryTransactionResult> {
    return {
      providerReference,
      status: 'pending',
      providerMessage: 'Awaiting customer approval on secondary sandbox',
    };
  }

  async initiateRefund(input: InitiateRefundInput): Promise<InitiateRefundResult> {
    return {
      providerReference: `SBX2-RF-${randomUUID()}`,
      status: 'succeeded',
      providerMessage: `Secondary refund processed for ${input.refundReference}`,
    };
  }

  verifyCallbackSignature(
    headers: Record<string, string | string[] | undefined>,
    rawBody: string,
    secret: string,
  ): boolean {
    const sigHeader = headers['x-sika-sandbox-signature'];
    const provided = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;
    if (!provided) return false;
    const expected = createHmac('sha256', secret || this.callbackSecret).update(rawBody).digest('hex');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(provided, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  parseCallback(body: Record<string, unknown>): ParsedCallback {
    const json = body as {
      providerReference: string;
      status: 'succeeded' | 'failed';
      amountMinor?: number | string;
      currency?: string;
      failureCode?: string;
      failureMessage?: string;
    };
    return {
      providerReference: json.providerReference,
      status: json.status,
      amountMinor: json.amountMinor !== undefined ? BigInt(json.amountMinor) : undefined,
      currency: json.currency,
      failureCode: json.failureCode,
      failureMessage: json.failureMessage,
    };
  }
}
