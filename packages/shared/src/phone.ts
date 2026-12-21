import type { RailCode } from './enums.js';

const GHANA_PREFIX_RAIL: Record<string, RailCode> = {
  '024': 'mtn_momo',
  '025': 'mtn_momo',
  '053': 'mtn_momo',
  '054': 'mtn_momo',
  '055': 'mtn_momo',
  '059': 'mtn_momo',
  '020': 'telecel_cash',
  '050': 'telecel_cash',
  '026': 'at_money',
  '027': 'at_money',
  '056': 'at_money',
  '057': 'at_money',
};

/**
 * Normalizes Ghanaian phone numbers to E.164 (+233XXXXXXXXX).
 * Accepts 0244123456, 233244123456, +233244123456, or with spaces/dashes.
 */
export function normalizeGhanaPhone(raw: string): string {
  const cleaned = raw.replace(/[\s\-()]/g, '');
  if (/^\+233[2-9][0-9]{8}$/.test(cleaned)) {
    return cleaned;
  }
  if (/^233[2-9][0-9]{8}$/.test(cleaned)) {
    return `+${cleaned}`;
  }
  if (/^0[2-9][0-9]{8}$/.test(cleaned)) {
    return `+233${cleaned.slice(1)}`;
  }
  throw new Error(`Invalid Ghana phone number: "${raw}"`);
}

/**
 * Returns a best-effort rail hint from prefix (note: numbers can be ported,
 * so telco name lookup is the authoritative confirmation).
 */
export function guessGhanaMobileRail(phoneE164: string): RailCode | null {
  const normalized = normalizeGhanaPhone(phoneE164);
  const localPrefix = `0${normalized.slice(4, 6)}`;
  return GHANA_PREFIX_RAIL[localPrefix] ?? null;
}
