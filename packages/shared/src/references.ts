import { randomBytes } from 'node:crypto';

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // excludes 0, O, 1, I for readability

function randomChars(length: number): string {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += ALPHABET[bytes[i]! % ALPHABET.length];
  }
  return out;
}

/**
 * Generates a public reference like "SK-7F3K-29QD".
 */
export function generateReference(prefix = 'SK'): string {
  return `${prefix}-${randomChars(4)}-${randomChars(4)}`;
}

/**
 * Generates a merchant public ID like "MID-104829".
 */
export function generateOrgPublicId(): string {
  const bytes = randomBytes(4);
  const num = 100000 + (bytes.readUInt32BE(0) % 900000);
  return `MID-${num}`;
}
