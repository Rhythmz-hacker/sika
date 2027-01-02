import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { PaystackAdapter } from '../paystack.adapter.js';

describe('PaystackAdapter', () => {
  const secretKey = 'sk_test_paystack_unit_secret';

  it('resolves Ghana MoMo account name via /bank/resolve', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: true, data: { account_name: 'KWAME MENSAH' } }),
    })) as unknown as typeof fetch;

    const adapter = new PaystackAdapter({ secretKey, fetchFn: fetchMock });
    const res = await adapter.resolveAccountName('mtn_momo', '+233244123456');
    expect(res).toEqual({ resolvedName: 'KWAME MENSAH', verified: true });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.paystack.co/bank/resolve?account_number=0244123456&bank_code=MTN',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('initiates MoMo collection (/charge) and card collection (/transaction/initialize)', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          status: true,
          data: { reference: 'SK-MOMO-1', status: 'pay_offline', display_text: 'Enter PIN' },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          status: true,
          message: 'Authorization URL created',
          data: { reference: 'SK-CARD-1', authorization_url: 'https://checkout.paystack.com/xyz' },
        }),
      }) as unknown as typeof fetch;

    const adapter = new PaystackAdapter({ secretKey, fetchFn: fetchMock });

    const momo = await adapter.initiateCollection({
      paymentReference: 'SK-MOMO-1',
      amountMinor: 2500n,
      currency: 'GHS',
      rail: 'telecel_cash',
      payerPhoneE164: '+233201234567',
    });
    expect(momo.status).toBe('pending');
    expect(momo.providerReference).toBe('SK-MOMO-1');

    const card = await adapter.initiateCollection({
      paymentReference: 'SK-CARD-1',
      amountMinor: 10000n,
      currency: 'GHS',
      rail: 'card_visa',
    });
    expect(card.status).toBe('pending');
    expect(card.providerReference).toBe('SK-CARD-1');
  });

  it('initiates MoMo disbursement via /transferrecipient + /transfer and queries status', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ status: true, data: { recipient_code: 'RCP_123' } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          status: true,
          data: { reference: 'WD-1', transfer_code: 'TRF_1', status: 'pending' },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          status: true,
          data: { reference: 'WD-1', status: 'success', amount: 5000, currency: 'GHS' },
        }),
      }) as unknown as typeof fetch;

    const adapter = new PaystackAdapter({ secretKey, fetchFn: fetchMock });

    const disb = await adapter.initiateDisbursement({
      transferReference: 'WD-1',
      amountMinor: 5000n,
      currency: 'GHS',
      rail: 'at_money',
      recipientPhoneE164: '+233275530190',
    });
    expect(disb.status).toBe('pending');
    expect(disb.providerReference).toBe('WD-1');

    const q = await adapter.queryTransaction('WD-1');
    expect(q.status).toBe('succeeded');
    expect(q.amountMinor).toBe(5000n);
  });

  it('verifies x-paystack-signature (HMAC-SHA512) and parses charge & transfer webhooks', () => {
    const adapter = new PaystackAdapter({ secretKey });
    const rawBody = JSON.stringify({
      event: 'charge.success',
      data: { reference: 'SK-123', amount: 24500, currency: 'GHS', gateway_response: 'Approved' },
    });
    const sig = createHmac('sha512', secretKey).update(rawBody).digest('hex');

    expect(
      adapter.verifyCallbackSignature({ 'x-paystack-signature': sig }, rawBody, secretKey),
    ).toBe(true);
    expect(
      adapter.verifyCallbackSignature({ 'x-paystack-signature': '0'.repeat(128) }, rawBody, secretKey),
    ).toBe(false);

    const parsed = adapter.parseCallback(JSON.parse(rawBody));
    expect(parsed).toEqual({
      providerReference: 'SK-123',
      status: 'succeeded',
      amountMinor: 24500n,
      currency: 'GHS',
      failureCode: undefined,
      failureMessage: 'Approved',
    });

    const failedTransfer = adapter.parseCallback({
      event: 'transfer.failed',
      data: { reference: 'WD-9', amount: 1000, currency: 'GHS', message: 'Transfer failed' },
    });
    expect(failedTransfer.status).toBe('failed');
    expect(failedTransfer.providerReference).toBe('WD-9');
  });
});
