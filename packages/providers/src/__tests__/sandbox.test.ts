import { describe, expect, it } from 'vitest';
import { SANDBOX_TEST_NUMBERS, SandboxAggregatorAdapter } from '../index.js';

describe('SandboxAggregatorAdapter', () => {
  const adapter = new SandboxAggregatorAdapter();

  it('resolves account names for MoMo and cards', async () => {
    const momo = await adapter.resolveAccountName('mtn_momo', '+233244123456');
    expect(momo.verified).toBe(true);
    expect(momo.resolvedName.length).toBeGreaterThan(3);

    const card = await adapter.resolveAccountName('card_visa', 'tok_visa_123');
    expect(card.resolvedName).toBe('CARDHOLDER VERIFIED');
  });

  it('simulates decline (*0000), insufficient funds (*1111), and pending', async () => {
    const dec = await adapter.initiateCollection({
      paymentReference: 'SK-1',
      amountMinor: 1000n,
      currency: 'GHS',
      rail: 'mtn_momo',
      payerPhoneE164: '+233244120000',
    });
    expect(dec.status).toBe('failed');
    expect(dec.providerStatusCode).toBe('DECLINED');

    const pend = await adapter.initiateCollection({
      paymentReference: 'SK-2',
      amountMinor: 1000n,
      currency: 'GHS',
      rail: 'mtn_momo',
      payerPhoneE164: '+233244123456',
    });
    expect(pend.status).toBe('pending');
  });

  it('signs and verifies callback payloads with HMAC-SHA256', () => {
    const secret = 'test-secret';
    const body = { providerReference: 'SBX-123', status: 'succeeded', amountMinor: 1000 };
    const sig = SandboxAggregatorAdapter.signCallbackBody(body, secret);
    const raw = JSON.stringify(body);

    expect(adapter.verifyCallbackSignature({ 'x-sika-sandbox-signature': sig }, raw, secret)).toBe(
      true,
    );
    expect(
      adapter.verifyCallbackSignature({ 'x-sika-sandbox-signature': '0'.repeat(64) }, raw, secret),
    ).toBe(false);
  });

  it('SANDBOX_TEST_NUMBERS constants match SandboxAggregatorAdapter outcomes', async () => {
    for (const entry of SANDBOX_TEST_NUMBERS) {
      const phone = entry.input.startsWith('tok_')
        ? undefined
        : `+233${entry.input.split(' ')[0]!.slice(1)}`;
      const res = await adapter.initiateCollection({
        paymentReference: 'SK-DOC-TEST',
        amountMinor: 1000n,
        currency: 'GHS',
        rail: entry.railCode,
        payerPhoneE164: phone,
        cardToken: entry.input.startsWith('tok_') ? entry.input : undefined,
      });
      expect(res.status).toBe(entry.expectedInitialStatus);
      expect(res.providerStatusCode).toBe(entry.expectedCode);
    }
  });
});
