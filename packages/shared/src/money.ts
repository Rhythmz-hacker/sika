import type { CurrencyCode } from './enums.js';

const CURRENCY_SYMBOLS: Record<CurrencyCode, string> = {
  GHS: '₵',
  USD: '$',
};

/**
 * Parses an integer minor-unit amount (pesewas) into a bigint.
 * Rejects floats, NaN, and non-numeric strings to enforce integer-only money.
 */
export function toMinorUnits(value: bigint | number | string): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new RangeError(`Money amount must be a safe integer in minor units, got: ${value}`);
    }
    return BigInt(value);
  }
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new RangeError(`Money amount must be an integer string in minor units, got: "${value}"`);
  }
  return BigInt(trimmed);
}

export function assertPositiveMinor(value: bigint | number | string, label = 'amount'): bigint {
  const minor = toMinorUnits(value);
  if (minor <= 0n) {
    throw new RangeError(`${label} must be > 0 minor units, got ${minor}`);
  }
  return minor;
}

/**
 * Formats minor units (e.g. 24500n pesewas) as "₵245.00".
 */
export function formatMinor(amountMinor: bigint | number | string, currency: CurrencyCode = 'GHS'): string {
  const minor = toMinorUnits(amountMinor);
  const sign = minor < 0n ? '-' : '';
  const abs = minor < 0n ? -minor : minor;
  const major = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  const symbol = CURRENCY_SYMBOLS[currency] ?? currency;
  return `${sign}${symbol}${major.toLocaleString('en-US')}.${frac}`;
}

export interface FeeRule {
  percentBps: number;
  fixedMinor: bigint;
  minMinor: bigint;
  capMinor: bigint | null;
}

/**
 * Computes fee in integer minor units using round-half-up (basis points: 100 bps = 1%).
 */
export function calculateFeeMinor(amountMinor: bigint, rule: FeeRule): bigint {
  if (amountMinor <= 0n) {
    throw new RangeError('amountMinor must be positive');
  }
  const bps = BigInt(rule.percentBps);
  // Half-up rounding for integer division by 10_000
  const percentFee = (amountMinor * bps + 5_000n) / 10_000n;
  let fee = percentFee + rule.fixedMinor;
  if (fee < rule.minMinor) fee = rule.minMinor;
  if (rule.capMinor !== null && fee > rule.capMinor) fee = rule.capMinor;
  if (fee > amountMinor) fee = amountMinor;
  return fee;
}
