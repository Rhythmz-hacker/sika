import { describe, expect, it } from 'vitest';
import { isBlockedIp, SsrfBlockedError, validateWebhookUrl } from '../index.js';

describe('SSRF protection for webhook URLs', () => {
  it.each([
    '10.0.0.1',
    '10.255.255.254',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.0.1',
    '192.168.1.100',
    '127.0.0.1',
    '127.0.1.1',
    '169.254.169.254',
    '0.0.0.0',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456:789a::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
  ])('blocks private/loopback/link-local/reserved IP: %s', async (ip) => {
    expect(isBlockedIp(ip)).toBe(true);
    const url = ip.includes(':') ? `https://[${ip}]/hook` : `https://${ip}/hook`;
    await expect(validateWebhookUrl(url)).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('blocks non-https schemes and ports other than 443 and 8443', async () => {
    await expect(validateWebhookUrl('http://8.8.8.8/hook')).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(validateWebhookUrl('https://8.8.8.8:8080/hook')).rejects.toBeInstanceOf(
      SsrfBlockedError,
    );
    await expect(validateWebhookUrl('https://8.8.8.8:3000/hook')).rejects.toBeInstanceOf(
      SsrfBlockedError,
    );
  });

  it('blocks hostnames whose DNS resolves to a private IP (DNS rebinding guard)', async () => {
    await expect(
      validateWebhookUrl('https://evil.example.com/hook', async () => [
        { address: '172.17.0.2', family: 4 },
      ]),
    ).rejects.toThrow(/blocked IP 172\.17\.0\.2/);
  });

  it('allows public https URLs on port 443 and 8443 and returns checked IP', async () => {
    const res443 = await validateWebhookUrl('https://merchant.example.com/webhook', async () => [
      { address: '93.184.216.34', family: 4 },
    ]);
    expect(res443.resolvedIp).toBe('93.184.216.34');
    expect(res443.port).toBe(443);

    const res8443 = await validateWebhookUrl(
      'https://merchant.example.com:8443/webhook',
      async () => [{ address: '93.184.216.34', family: 4 }],
    );
    expect(res8443.port).toBe(8443);
  });
});
