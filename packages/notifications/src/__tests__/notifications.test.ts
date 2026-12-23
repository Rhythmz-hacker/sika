import { describe, expect, it } from 'vitest';
import {
  assertNoHeaderInjection,
  assertSafeEmailAddress,
  isEmailAllowedInStaging,
  listEmailTemplates,
  maskAccountNumber,
  maskEmailForSupport,
  renderEmailTemplate,
} from '../index.js';

describe('@sika/notifications templates & safety', () => {
  it('renders all 26 templates in HTML and plain text without sensitive data', () => {
    const all = listEmailTemplates();
    expect(all.length).toBe(26);

    for (const item of all) {
      expect(item.sample.subject.length).toBeGreaterThan(3);
      expect(item.sample.html).toContain('SIKA');
      expect(item.sample.text).toContain('Medaase');
      expect(item.sample.html).not.toMatch(/GHA-\d{9}-\d/i);
      expect(item.sample.html).not.toMatch(/\bsk_(live|test)_[0-9a-zA-Z]{8,}/);
      if (item.sample.isSecurity) {
        expect(item.sample.html).not.toContain('Unsubscribe');
      } else {
        expect(item.sample.html).toContain('Unsubscribe');
      }
    }
  });

  it('escapes HTML in user-supplied business names and people names', () => {
    const rendered = renderEmailTemplate('merchant_welcome', {
      businessName: '<script>alert(1)</script> & Co',
      dashboardUrl: 'https://sika.munpesa.com/dashboard',
    });
    expect(rendered.html).not.toContain('<script>');
    expect(rendered.html).toContain('&lt;script&gt;alert(1)&lt;&#x2F;script&gt; &amp; Co');
  });

  it('blocks Ghana Card numbers and API secret keys from appearing in templates', () => {
    expect(() =>
      renderEmailTemplate('kyc_document_needs_fixing', {
        businessName: 'GHA-123456789-0',
        documentType: 'Ghana Card',
        reason: 'Blurry',
        activateUrl: 'https://sika.munpesa.com/dashboard/activate',
      }),
    ).toThrow(/Sensitive data/);

    expect(() =>
      renderEmailTemplate('api_key_created', {
        businessName: 'Test Shop',
        keyLabel: 'sk_live_abcdefgh123456',
        keyPrefix: 'sk_live_abcd',
        mode: 'live',
        developersUrl: 'https://sika.munpesa.com/dashboard/developers',
      }),
    ).toThrow(/Sensitive data/);
  });

  it('masks account numbers and support email addresses', () => {
    expect(maskAccountNumber('12345678903456')).toBe('•••• 3456');
    expect(maskEmailForSupport('kwame@sika.gh')).toBe('k***@sika.gh');
  });

  it('blocks header injection in email addresses and subjects', () => {
    expect(() => assertSafeEmailAddress('victim@example.com\r\nBcc: evil@evil.com')).toThrow(
      /Header injection/,
    );
    expect(() => assertNoHeaderInjection('Hello\nBcc: evil@evil.com', 'subject')).toThrow(
      /Header injection/,
    );
  });

  it('evaluates staging EMAIL_ALLOWLIST for exact emails and domains', () => {
    const allowlist = 'qa@sika.gh, @munpesa.com';
    expect(isEmailAllowedInStaging('qa@sika.gh', allowlist)).toBe(true);
    expect(isEmailAllowedInStaging('ama@munpesa.com', allowlist)).toBe(true);
    expect(isEmailAllowedInStaging('real.customer@gmail.com', allowlist)).toBe(false);
  });
});
