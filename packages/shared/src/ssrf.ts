import { lookup } from 'node:dns/promises';
import net from 'node:net';

export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfBlockedError';
  }
}

const ALLOWED_HTTPS_PORTS = new Set([443, 8443]);

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

function inCidr4(ipInt: number, base: string, prefix: number): boolean {
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (ipv4ToInt(base) & mask);
}

export function isBlockedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();

  // Unwrap IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (ip.startsWith('::ffff:')) {
    const rest = ip.slice('::ffff:'.length);
    if (net.isIPv4(rest)) {
      return isBlockedIp(rest);
    }
    const hexParts = rest.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0]!, 16);
      const lo = parseInt(hexParts[1]!, 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isBlockedIp(v4);
      }
    }
  }

  if (net.isIPv4(ip)) {
    const n = ipv4ToInt(ip);
    return (
      inCidr4(n, '0.0.0.0', 8) || // "this" network
      inCidr4(n, '10.0.0.0', 8) || // RFC1918 private
      inCidr4(n, '100.64.0.0', 10) || // CGNAT / shared address space
      inCidr4(n, '127.0.0.0', 8) || // loopback
      inCidr4(n, '169.254.0.0', 16) || // link-local / cloud metadata
      inCidr4(n, '172.16.0.0', 12) || // RFC1918 private + Docker default bridge
      inCidr4(n, '192.0.0.0', 24) || // IETF protocol assignments
      inCidr4(n, '192.0.2.0', 24) || // TEST-NET-1
      inCidr4(n, '192.168.0.0', 16) || // RFC1918 private
      inCidr4(n, '198.18.0.0', 15) || // benchmarking
      inCidr4(n, '224.0.0.0', 4) || // multicast
      inCidr4(n, '240.0.0.0', 4) // reserved / broadcast
    );
  }

  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    const firstHextet = parseInt(ip.split(':')[0] || '0', 16);
    if (Number.isNaN(firstHextet)) return true;
    // fc00::/7 (Unique Local Addresses: fc00..fdff)
    if ((firstHextet & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (Link-local)
    if ((firstHextet & 0xffc0) === 0xfe80) return true;
    // ff00::/8 (Multicast)
    if ((firstHextet & 0xff00) === 0xff00) return true;
    return false;
  }

  return true;
}

export interface ValidatedWebhookTarget {
  url: URL;
  hostname: string;
  port: number;
  resolvedIp: string;
  family: 4 | 6;
}

/**
 * Validates a webhook URL for SSRF safety:
 * - https:// only
 * - ports 443 or 8443 only
 * - resolves DNS and rejects private, loopback, link-local, and reserved IPs
 */
export async function validateWebhookUrl(
  rawUrl: string,
  dnsLookup: (hostname: string) => Promise<Array<{ address: string; family: number }>> = (h) =>
    lookup(h, { all: true }),
): Promise<ValidatedWebhookTarget> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new SsrfBlockedError('Invalid webhook URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new SsrfBlockedError('Webhook URL must use https://');
  }

  const port = parsed.port ? Number(parsed.port) : 443;
  if (!ALLOWED_HTTPS_PORTS.has(port)) {
    throw new SsrfBlockedError(`Webhook port ${port} is not allowed (only 443 and 8443)`);
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new SsrfBlockedError('Webhook URL hostname is missing');
  }

  if (net.isIP(hostname) !== 0) {
    if (isBlockedIp(hostname)) {
      throw new SsrfBlockedError(`Webhook IP ${hostname} is blocked (private/reserved)`);
    }
    return {
      url: parsed,
      hostname,
      port,
      resolvedIp: hostname,
      family: net.isIPv6(hostname) ? 6 : 4,
    };
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await dnsLookup(hostname);
  } catch {
    throw new SsrfBlockedError(`Unable to resolve webhook hostname: ${hostname}`);
  }

  if (!records || records.length === 0) {
    throw new SsrfBlockedError(`No DNS records for webhook hostname: ${hostname}`);
  }

  for (const rec of records) {
    if (isBlockedIp(rec.address)) {
      throw new SsrfBlockedError(
        `Webhook hostname ${hostname} resolved to blocked IP ${rec.address}`,
      );
    }
  }

  const first = records[0]!;
  return {
    url: parsed,
    hostname,
    port,
    resolvedIp: first.address,
    family: first.family === 6 ? 6 : 4,
  };
}
