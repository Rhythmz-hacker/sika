import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ALGO = 'aes-256-gcm';
const IV_LEN = 12;
const TAG_LEN = 16;

function parseKey(keyHex: string): Buffer {
  const buf = Buffer.from(keyHex, 'hex');
  if (buf.length !== 32) {
    throw new Error('ENCRYPTION_KEY_HEX must be 64 hex characters (32 bytes)');
  }
  return buf;
}

/**
 * Encrypts sensitive PII/financial strings (e.g., Ghana Card number, bank account)
 * into a single Buffer: [12-byte IV | 16-byte AuthTag | Ciphertext] for bytea storage.
 */
export function encryptField(plaintext: string, keyHex: string): Buffer {
  const key = parseKey(keyHex);
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv(ALGO, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]);
}

export function decryptField(payload: Buffer, keyHex: string): string {
  if (payload.length < IV_LEN + TAG_LEN) {
    throw new Error('Invalid encrypted payload');
  }
  const key = parseKey(keyHex);
  const iv = payload.subarray(0, IV_LEN);
  const tag = payload.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const ciphertext = payload.subarray(IV_LEN + TAG_LEN);
  const decipher = createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/**
 * Keyed HMAC-SHA256 blind index for duplicate detection / blocklist lookups.
 */
export function hashForLookup(value: string, pepper: string): string {
  return createHmac('sha256', pepper).update(value.trim().toLowerCase()).digest('hex');
}

export function signHmacSha256(payload: string | Buffer, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

export function verifyHmacSha256(payload: string | Buffer, secret: string, signatureHex: string): boolean {
  const expected = signHmacSha256(payload, secret);
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(signatureHex, 'hex');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
