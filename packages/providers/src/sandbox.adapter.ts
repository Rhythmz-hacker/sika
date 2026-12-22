import { randomBytes } from 'node:crypto';
import { signHmacSha256, verifyHmacSha256, type RailCode } from '@sika/shared';
import type {
  AccountNameResolution,
  InitiateCollectionInput,
  InitiateCollectionResult,
  InitiateRefundInput,
  InitiateRefundResult,
  ParsedCallback,
  PaymentProviderAdapter,
} from './adapter.interface.js';

export const SANDBOX_DECLINE_SUFFIX = '0000';
export const SANDBOX_INSUFFICIENT_FUNDS_SUFFIX = '1111';
export const SANDBOX_TIMEOUT_SUFFIX = '9999';

export interface SandboxTestNumber {
  input: string;
  suffix: string | null;
  rail: string;
  railCode: RailCode;
  resolvedName: string;
  outcome: string;
  expectedInitialStatus: 'pending' | 'failed';
  expectedCode: string;
}

export const SANDBOX_TEST_NUMBERS: readonly SandboxTestNumber[] = [
  {
    input: '0244123456',
    suffix: null,
    rail: 'MTN MoMo',
    railCode: 'mtn_momo',
    resolvedName: 'AMA SERWAA MENSAH',
    outcome: 'Pending -> Succeeded callback',
    expectedInitialStatus: 'pending',
    expectedCode: 'PENDING_APPROVAL',
  },
  {
    input: `020000${SANDBOX_DECLINE_SUFFIX} (*${SANDBOX_DECLINE_SUFFIX})`,
    suffix: SANDBOX_DECLINE_SUFFIX,
    rail: 'Telecel Cash',
    railCode: 'telecel_cash',
    resolvedName: 'AMA SERWAA MENSAH',
    outcome: 'Synchronous decline',
    expectedInitialStatus: 'failed',
    expectedCode: 'DECLINED',
  },
  {
    input: `024400${SANDBOX_INSUFFICIENT_FUNDS_SUFFIX} (*${SANDBOX_INSUFFICIENT_FUNDS_SUFFIX})`,
    suffix: SANDBOX_INSUFFICIENT_FUNDS_SUFFIX,
    rail: 'MTN MoMo',
    railCode: 'mtn_momo',
    resolvedName: 'KWAME BOATENG',
    outcome: 'Insufficient funds',
    expectedInitialStatus: 'failed',
    expectedCode: 'INSUFFICIENT_FUNDS',
  },
  {
    input: `027700${SANDBOX_TIMEOUT_SUFFIX} (*${SANDBOX_TIMEOUT_SUFFIX})`,
    suffix: SANDBOX_TIMEOUT_SUFFIX,
    rail: 'AT Money',
    railCode: 'at_money',
    resolvedName: 'AKOSUA AGYEMAN',
    outcome: 'PIN prompt timeout (expires)',
    expectedInitialStatus: 'pending',
    expectedCode: 'PENDING_APPROVAL',
  },
  {
    input: 'tok_visa_4242',
    suffix: null,
    rail: 'Card (Visa)',
    railCode: 'card_visa',
    resolvedName: 'CARDHOLDER VERIFIED',
    outcome: 'Approved via acquirer token',
    expectedInitialStatus: 'pending',
    expectedCode: 'PENDING_APPROVAL',
  },
];

const SANDBOX_NAMES = [
  'AMA SERWAA MENSAH',
  'KWAME BOATENG',
  'KOFI ADJEI',
  'ABENA OSEI BONSU',
  'YAW OWUSU',
  'AKOSUA AGYEMAN',
];

export class SandboxAggregatorAdapter implements PaymentProviderAdapter {
  readonly code = 'sandbox_aggregator';

  async resolveAccountName(
    rail: RailCode,
    accountIdentifier: string,
  ): Promise<AccountNameResolution> {
    if (rail === 'card_visa' || rail === 'card_mastercard') {
      return { resolvedName: 'CARDHOLDER VERIFIED', verified: true };
    }
    const digits = accountIdentifier.replace(/\D/g, '');
    const lastDigit = Number(digits.slice(-1) || '0');
    const name = SANDBOX_NAMES[lastDigit % SANDBOX_NAMES.length]!;
    return { resolvedName: name, verified: true };
  }

  async initiateCollection(input: InitiateCollectionInput): Promise<InitiateCollectionResult> {
    const start = Date.now();
    const providerReference = `SBX-${randomBytes(6).toString('hex').toUpperCase()}`;
    const phone = input.payerPhoneE164 ?? '';

    if (phone.endsWith(SANDBOX_DECLINE_SUFFIX)) {
      return {
        providerReference,
        status: 'failed',
        providerStatusCode: 'DECLINED',
        providerMessage: 'Transaction declined by sandbox wallet',
        latencyMs: Math.max(1, Date.now() - start),
        costMinor: 0n,
      };
    }

    if (phone.endsWith(SANDBOX_INSUFFICIENT_FUNDS_SUFFIX)) {
      return {
        providerReference,
        status: 'failed',
        providerStatusCode: 'INSUFFICIENT_FUNDS',
        providerMessage: 'Insufficient funds in customer MoMo wallet',
        latencyMs: Math.max(1, Date.now() - start),
        costMinor: 0n,
      };
    }

    // Default (including *9999 for PIN timeout simulation) returns 'pending' awaiting callback
    return {
      providerReference,
      status: 'pending',
      providerStatusCode: 'PENDING_APPROVAL',
      providerMessage: 'USSD prompt sent to customer phone',
      latencyMs: Math.max(1, Date.now() - start),
      costMinor: (input.amountMinor * 100n + 5000n) / 10000n,
    };
  }

  async initiateRefund(input: InitiateRefundInput): Promise<InitiateRefundResult> {
    const providerReference = `SBX-RF-${randomBytes(5).toString('hex').toUpperCase()}`;
    if (input.reason === '__fail_refund__') {
      return {
        providerReference,
        status: 'failed',
        providerMessage: 'Sandbox refund rejected by upstream provider',
      };
    }
    return {
      providerReference,
      status: 'succeeded',
      providerMessage: `Refunded ${input.amountMinor} minor units`,
    };
  }

  verifyCallbackSignature(
    headers: Record<string, string | string[] | undefined>,
    rawBody: string,
    secret: string,
  ): boolean {
    const rawHeader = headers['x-sika-sandbox-signature'];
    const sig = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    if (!sig || !/^[0-9a-fA-F]{64}$/.test(sig)) {
      return false;
    }
    return verifyHmacSha256(rawBody, secret, sig);
  }

  parseCallback(body: Record<string, unknown>): ParsedCallback {
    const providerReference = String(body.providerReference ?? '');
    const status = body.status === 'succeeded' ? 'succeeded' : 'failed';
    return {
      providerReference,
      status,
      amountMinor:
        body.amountMinor !== undefined ? BigInt(String(body.amountMinor)) : undefined,
      currency: typeof body.currency === 'string' ? body.currency : undefined,
      failureCode: typeof body.failureCode === 'string' ? body.failureCode : undefined,
      failureMessage: typeof body.failureMessage === 'string' ? body.failureMessage : undefined,
    };
  }

  static signCallbackBody(body: Record<string, unknown>, secret: string): string {
    return signHmacSha256(JSON.stringify(body), secret);
  }
}
