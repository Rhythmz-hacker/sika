import { describe, expect, it } from 'vitest';
import {
  assertPositiveMinor,
  calculateFeeMinor,
  decryptField,
  encryptField,
  formatMinor,
  generateOrgPublicId,
  generateReference,
  guessGhanaMobileRail,
  hashForLookup,
  normalizeGhanaPhone,
  signHmacSha256,
  toMinorUnits,
  verifyHmacSha256,
} from '../index.js';

describe('money helpers', () => {
  it('parses integer minor units and rejects floats', () => {
    expect(toMinorUnits(24500)).toBe(24500n);
    expect(toMinorUnits('10050')).toBe(10050n);
    expect(() => toMinorUnits(24.5)).toThrow();
    expect(() => toMinorUnits('24.50')).toThrow();
    expect(() => assertPositiveMinor(0)).toThrow();
  });

  it('formats GHS and USD properly', () => {
    expect(formatMinor(24500n, 'GHS')).toBe('₵245.00');
    expect(formatMinor(5n, 'GHS')).toBe('₵0.05');
    expect(formatMinor(-1250n, 'USD')).toBe('-$12.50');
  });

  it('calculates fees with round-half-up, fixed, min, and cap in integer pesewas', () => {
    const rule = { percentBps: 195, fixedMinor: 0n, minMinor: 10n, capMinor: 20000n };
    expect(calculateFeeMinor(10000n, rule)).toBe(195n); // 1.95% of 100.00 = 1.95
    expect(calculateFeeMinor(100n, rule)).toBe(10n); // min fee
    expect(calculateFeeMinor(5000000n, rule)).toBe(20000n); // capped at ₵200.00

    // Exact round-half-up boundary (50 bps = 0.50%):
    // 100 * 50 / 10000 = 0.50 -> rounds UP to 1
    // 99 * 50 / 10000 = 0.495 -> rounds DOWN to 0
    const halfUpRule = { percentBps: 50, fixedMinor: 0n, minMinor: 0n, capMinor: null };
    expect(calculateFeeMinor(100n, halfUpRule)).toBe(1n);
    expect(calculateFeeMinor(99n, halfUpRule)).toBe(0n);

    // Fixed fee + min + cap
    const fixedRule = { percentBps: 150, fixedMinor: 50n, minMinor: 100n, capMinor: 500n };
    expect(calculateFeeMinor(1000n, fixedRule)).toBe(100n); // 15 + 50 = 65 -> clamped to min 100
    expect(calculateFeeMinor(100000n, fixedRule)).toBe(500n); // 1500 + 50 = 1550 -> capped at 500
  });
});

describe('phone & references', () => {
  it('normalizes Ghana phone numbers and guesses rail', () => {
    expect(normalizeGhanaPhone('024 412 3456')).toBe('+233244123456');
    expect(normalizeGhanaPhone('233201234567')).toBe('+233201234567');
    expect(guessGhanaMobileRail('0244123456')).toBe('mtn_momo');
    expect(guessGhanaMobileRail('0501234567')).toBe('telecel_cash');
    expect(guessGhanaMobileRail('0271234567')).toBe('at_money');
    expect(() => normalizeGhanaPhone('12345')).toThrow();
  });

  it('generates formatted references and org public IDs', () => {
    expect(generateReference('SK')).toMatch(/^SK-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(generateOrgPublicId()).toMatch(/^MID-\d{6}$/);
  });
});

describe('crypto helpers', () => {
  const keyHex = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  it('encrypts and decrypts fields with AES-256-GCM', () => {
    const encrypted = encryptField('GHA-123456789-0', keyHex);
    expect(encrypted.toString('utf8')).not.toContain('GHA-123456789-0');
    expect(decryptField(encrypted, keyHex)).toBe('GHA-123456789-0');
  });

  it('hashes deterministically and verifies HMAC signatures', () => {
    const h1 = hashForLookup('GHA-123456789-0', 'pepper');
    const h2 = hashForLookup('gha-123456789-0 ', 'pepper');
    expect(h1).toBe(h2);

    const sig = signHmacSha256('{"event":"payment.succeeded"}', 'secret');
    expect(verifyHmacSha256('{"event":"payment.succeeded"}', 'secret', sig)).toBe(true);
    expect(verifyHmacSha256('{"event":"payment.failed"}', 'secret', sig)).toBe(false);
  });
});
