import { createHmac, timingSafeEqual } from 'node:crypto';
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

export interface PaystackAdapterConfig {
  secretKey: string;
  baseUrl?: string;
  fetchFn?: typeof fetch;
}

const MOMO_CHANNEL_CODE: Record<string, string> = {
  mtn_momo: 'mtn',
  telecel_cash: 'vod',
  at_money: 'atl',
};

const MOMO_BANK_CODE: Record<string, string> = {
  mtn_momo: 'MTN',
  telecel_cash: 'VOD',
  at_money: 'ATL',
};

function toLocalGhanaPhone(phoneE164: string): string {
  const digits = phoneE164.replace(/\D/g, '');
  if (digits.startsWith('233') && digits.length === 12) {
    return `0${digits.slice(3)}`;
  }
  if (digits.length === 9) {
    return `0${digits}`;
  }
  return digits;
}

export class PaystackAdapter implements PaymentProviderAdapter {
  readonly code = 'paystack';
  private readonly secretKey: string;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(config: PaystackAdapterConfig) {
    this.secretKey = config.secretKey;
    this.baseUrl = (config.baseUrl ?? 'https://api.paystack.co').replace(/\/+$/, '');
    this.fetchFn = config.fetchFn ?? fetch;
  }

  private assertConfigured(): void {
    if (!this.secretKey) {
      throw new Error('PAYSTACK_SECRET_KEY is not configured');
    }
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<{ ok: boolean; status: number; data: T; message?: string }> {
    this.assertConfigured();
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.secretKey}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json()) as { status?: boolean; message?: string; data?: T };
    return {
      ok: res.ok && json.status !== false,
      status: res.status,
      data: (json.data ?? {}) as T,
      message: json.message,
    };
  }

  async resolveAccountName(
    rail: RailCode,
    accountIdentifier: string,
  ): Promise<AccountNameResolution> {
    const bankCode = MOMO_BANK_CODE[rail];
    if (!bankCode) {
      return { resolvedName: 'Cardholder', verified: false };
    }
    const localPhone = toLocalGhanaPhone(accountIdentifier);
    const res = await this.request<{ account_name?: string }>(
      'GET',
      `/bank/resolve?account_number=${encodeURIComponent(localPhone)}&bank_code=${encodeURIComponent(bankCode)}`,
    );
    if (!res.ok || !res.data.account_name) {
      return { resolvedName: localPhone, verified: false };
    }
    return { resolvedName: res.data.account_name, verified: true };
  }

  async initiateCollection(input: InitiateCollectionInput): Promise<InitiateCollectionResult> {
    const start = Date.now();
    const momoProvider = MOMO_CHANNEL_CODE[input.rail];

    if (momoProvider) {
      const localPhone = toLocalGhanaPhone(input.payerPhoneE164 ?? '');
      const res = await this.request<{
        reference?: string;
        status?: string;
        display_text?: string;
        gateway_response?: string;
      }>('POST', '/charge', {
        email: 'payments@sika.gh',
        amount: Number(input.amountMinor),
        currency: input.currency,
        reference: input.paymentReference,
        mobile_money: {
          phone: localPhone,
          provider: momoProvider,
        },
        metadata: {
          rail: input.rail,
          description: input.description ?? undefined,
        },
      });

      const rawStatus = (res.data.status ?? '').toLowerCase();
      const status: InitiateCollectionResult['status'] = !res.ok || rawStatus === 'failed'
        ? 'failed'
        : rawStatus === 'success'
          ? 'succeeded'
          : 'pending';

      return {
        providerReference: res.data.reference ?? input.paymentReference,
        status,
        providerStatusCode: rawStatus ? rawStatus.toUpperCase() : String(res.status),
        providerMessage:
          res.data.display_text ?? res.data.gateway_response ?? res.message ?? 'Paystack charge',
        latencyMs: Math.max(1, Date.now() - start),
        costMinor: 0n,
      };
    }

    // Card collection via Paystack initialize (returns authorization URL / reference, settles via webhook)
    const res = await this.request<{ reference?: string; authorization_url?: string }>(
      'POST',
      '/transaction/initialize',
      {
        email: 'cards@sika.gh',
        amount: Number(input.amountMinor),
        currency: input.currency,
        reference: input.paymentReference,
        channels: ['card'],
        metadata: {
          rail: input.rail,
          description: input.description ?? undefined,
        },
      },
    );

    return {
      providerReference: res.data.reference ?? input.paymentReference,
      status: res.ok ? 'pending' : 'failed',
      providerStatusCode: res.ok ? 'INITIALIZED' : String(res.status),
      providerMessage: res.message ?? 'Paystack card checkout initialized',
      latencyMs: Math.max(1, Date.now() - start),
      costMinor: 0n,
    };
  }

  async initiateDisbursement(
    input: InitiateDisbursementInput,
  ): Promise<InitiateDisbursementResult> {
    const start = Date.now();
    const bankCode = MOMO_BANK_CODE[input.rail];
    if (!bankCode) {
      return {
        providerReference: input.transferReference,
        status: 'failed',
        providerStatusCode: 'UNSUPPORTED_RAIL',
        providerMessage: `Paystack disbursement does not support rail ${input.rail}`,
        latencyMs: Math.max(1, Date.now() - start),
        costMinor: 0n,
      };
    }

    const localPhone = toLocalGhanaPhone(input.recipientPhoneE164);
    const recipRes = await this.request<{ recipient_code?: string }>('POST', '/transferrecipient', {
      type: 'mobile_money',
      name: localPhone,
      account_number: localPhone,
      bank_code: bankCode,
      currency: input.currency,
    });
    if (!recipRes.ok || !recipRes.data.recipient_code) {
      return {
        providerReference: input.transferReference,
        status: 'failed',
        providerStatusCode: 'RECIPIENT_ERROR',
        providerMessage: recipRes.message ?? 'Failed to create Paystack transfer recipient',
        latencyMs: Math.max(1, Date.now() - start),
        costMinor: 0n,
      };
    }

    const trfRes = await this.request<{
      reference?: string;
      transfer_code?: string;
      status?: string;
    }>('POST', '/transfer', {
      source: 'balance',
      amount: Number(input.amountMinor),
      recipient: recipRes.data.recipient_code,
      reference: input.transferReference,
      reason: input.description ?? `Sika disbursement ${input.transferReference}`,
    });

    const rawStatus = (trfRes.data.status ?? '').toLowerCase();
    const status: InitiateDisbursementResult['status'] =
      !trfRes.ok || rawStatus === 'failed' || rawStatus === 'reversed'
        ? 'failed'
        : rawStatus === 'success'
          ? 'succeeded'
          : 'pending';

    return {
      providerReference: trfRes.data.reference ?? trfRes.data.transfer_code ?? input.transferReference,
      status,
      providerStatusCode: rawStatus ? rawStatus.toUpperCase() : String(trfRes.status),
      providerMessage: trfRes.message ?? 'Paystack transfer initiated',
      latencyMs: Math.max(1, Date.now() - start),
      costMinor: 0n,
    };
  }

  async queryTransaction(providerReference: string): Promise<QueryTransactionResult> {
    try {
      const res = await this.request<{
        reference?: string;
        status?: string;
        amount?: number;
        currency?: string;
        gateway_response?: string;
      }>('GET', `/transaction/verify/${encodeURIComponent(providerReference)}`);

      if (!res.ok) {
        return {
          providerReference,
          status: 'unknown',
          providerMessage: res.message ?? `HTTP ${res.status}`,
        };
      }
      const raw = (res.data.status ?? '').toLowerCase();
      const status: QueryTransactionResult['status'] =
        raw === 'success'
          ? 'succeeded'
          : raw === 'failed' || raw === 'reversed'
            ? 'failed'
            : raw === 'pending' || raw === 'ongoing' || raw === 'abandoned'
              ? 'pending'
              : 'unknown';

      return {
        providerReference: res.data.reference ?? providerReference,
        status,
        amountMinor: res.data.amount !== undefined ? BigInt(res.data.amount) : undefined,
        currency: res.data.currency,
        providerMessage: res.data.gateway_response ?? res.message,
      };
    } catch (err) {
      return {
        providerReference,
        status: 'unknown',
        providerMessage: err instanceof Error ? err.message : 'Query failed',
      };
    }
  }

  async initiateRefund(input: InitiateRefundInput): Promise<InitiateRefundResult> {
    const res = await this.request<{ id?: number | string; status?: string }>(
      'POST',
      '/refund',
      {
        transaction: input.originalProviderReference,
        amount: Number(input.amountMinor),
        customer_note: input.reason ?? undefined,
      },
    );
    const raw = (res.data.status ?? '').toLowerCase();
    return {
      providerReference: String(res.data.id ?? input.refundReference),
      status: !res.ok || raw === 'failed' ? 'failed' : raw === 'processed' ? 'succeeded' : 'pending',
      providerMessage: res.message ?? 'Paystack refund requested',
    };
  }

  verifyCallbackSignature(
    headers: Record<string, string | string[] | undefined>,
    rawBody: string,
    secret: string,
  ): boolean {
    if (!secret) return false;
    const rawHeader =
      headers['x-paystack-signature'] ?? headers['X-Paystack-Signature'];
    const sig = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    if (!sig || !/^[0-9a-fA-F]{128}$/.test(sig)) {
      return false;
    }
    const expected = createHmac('sha512', secret).update(rawBody).digest('hex');
    return timingSafeEqual(Buffer.from(sig.toLowerCase(), 'utf8'), Buffer.from(expected, 'utf8'));
  }

  parseCallback(body: Record<string, unknown>): ParsedCallback {
    const event = String(body.event ?? '');
    const data = (body.data ?? {}) as Record<string, unknown>;
    const providerReference = String(data.reference ?? data.transfer_code ?? '');
    const status: ParsedCallback['status'] =
      event === 'charge.success' || event === 'transfer.success' ? 'succeeded' : 'failed';

    return {
      providerReference,
      status,
      amountMinor: data.amount !== undefined ? BigInt(String(data.amount)) : undefined,
      currency: typeof data.currency === 'string' ? data.currency : undefined,
      failureCode: typeof data.status === 'string' ? data.status : undefined,
      failureMessage:
        typeof data.gateway_response === 'string'
          ? data.gateway_response
          : typeof data.message === 'string'
            ? data.message
            : undefined,
    };
  }
}
