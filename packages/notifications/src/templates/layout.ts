import {
  assertNoHeaderInjection,
  assertNoSensitiveData,
  escapeHtml,
} from '../providers/validation.js';

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
  isSecurity: boolean;
}

export interface EmailLayoutOptions {
  subject: string;
  greeting?: string;
  headline: string;
  paragraphs: string[];
  details?: Array<{ label: string; value: string }>;
  cta?: { label: string; url: string };
  footerNote?: string;
  unsubscribeUrl?: string;
  isSecurity: boolean;
}

function assertSafeUrl(url: string): string {
  const trimmed = assertNoHeaderInjection(url, 'url').trim();
  if (!trimmed.startsWith('https://') && !trimmed.startsWith('http://') && !trimmed.startsWith('/')) {
    throw new Error(`Unsafe email link URL: ${url}`);
  }
  return trimmed;
}

function escapeAttr(url: string): string {
  return url
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function renderSikaEmail(opts: EmailLayoutOptions): RenderedEmail {
  const subject = assertNoHeaderInjection(opts.subject, 'subject');
  assertNoSensitiveData(subject, 'subject');

  const greeting = opts.greeting ?? 'Akwaaba';
  const headlineHtml = escapeHtml(opts.headline);
  const greetingHtml = escapeHtml(greeting);

  const paragraphsHtml = opts.paragraphs
    .map(
      (p) =>
        `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:#14201B;">${escapeHtml(p)}</p>`,
    )
    .join('\n');

  const detailsHtml =
    opts.details && opts.details.length > 0
      ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:16px 0;background-color:#F3EBDD;border:1px solid #DFD3BE;border-radius:10px;">
          ${opts.details
            .map(
              (d) => `<tr>
                <td style="padding:10px 14px;font-size:13px;color:#5A665E;border-bottom:1px solid #E8DEC9;width:40%;">${escapeHtml(d.label)}</td>
                <td style="padding:10px 14px;font-size:13px;font-weight:600;color:#14201B;border-bottom:1px solid #E8DEC9;">${escapeHtml(d.value)}</td>
              </tr>`,
            )
            .join('\n')}
        </table>`
      : '';

  const ctaUrl = opts.cta ? assertSafeUrl(opts.cta.url) : null;
  const ctaHtml =
    opts.cta && ctaUrl
      ? `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:22px 0 8px;">
          <tr>
            <td style="border-radius:10px;background-color:#0F3D2E;">
              <a href="${escapeAttr(ctaUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:13px 22px;font-size:15px;font-weight:600;color:#FFFFFF;text-decoration:none;border-radius:10px;">
                ${escapeHtml(opts.cta.label)}
              </a>
            </td>
          </tr>
        </table>
        <p style="margin:8px 0 0;font-size:12px;line-height:1.4;color:#5A665E;word-break:break-all;">
          Or open: <a href="${escapeAttr(ctaUrl)}" style="color:#0F3D2E;">${escapeHtml(ctaUrl)}</a>
        </p>`
      : '';

  const unsubUrl = !opts.isSecurity && opts.unsubscribeUrl ? assertSafeUrl(opts.unsubscribeUrl) : null;
  const footerExtra = unsubUrl
    ? `<p style="margin:10px 0 0;font-size:12px;color:#5A665E;">Don't want these emails? <a href="${escapeAttr(unsubUrl)}" style="color:#0F3D2E;">Unsubscribe</a></p>`
    : '';

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#F3EBDD;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#14201B;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F3EBDD;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:14px;overflow:hidden;border:1px solid #DFD3BE;">
          <tr>
            <td style="height:6px;background:linear-gradient(90deg,#0F3D2E 0%,#E2A72E 50%,#B4442B 100%);background-color:#0F3D2E;"></td>
          </tr>
          <tr>
            <td style="padding:20px 24px 14px;background-color:#0F3D2E;color:#FFFFFF;">
              <span style="display:inline-block;font-size:18px;font-weight:700;letter-spacing:0.04em;color:#FFFFFF;">SIKA</span>
              <span style="display:inline-block;margin-left:8px;font-size:12px;color:#E2A72E;">Ghana Payments</span>
            </td>
          </tr>
          <tr>
            <td style="padding:24px;">
              <p style="margin:0 0 6px;font-size:13px;font-weight:600;color:#0F3D2E;text-transform:uppercase;letter-spacing:0.04em;">${greetingHtml}</p>
              <h1 style="margin:0 0 16px;font-size:21px;line-height:1.3;color:#14201B;">${headlineHtml}</h1>
              ${paragraphsHtml}
              ${detailsHtml}
              ${ctaHtml}
              ${opts.footerNote ? `<p style="margin:18px 0 0;font-size:13px;line-height:1.45;color:#5A665E;">${escapeHtml(opts.footerNote)}</p>` : ''}
            </td>
          </tr>
          <tr>
            <td style="padding:16px 24px;background-color:#FAF6EE;border-top:1px solid #EDE3D2;">
              <p style="margin:0;font-size:12px;color:#5A665E;">Medaase, The Sika Team</p>
              ${footerExtra}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textLines: string[] = [
    `SIKA — ${greeting}`,
    '',
    opts.headline,
    '',
    ...opts.paragraphs,
  ];
  if (opts.details && opts.details.length > 0) {
    textLines.push('');
    for (const d of opts.details) {
      textLines.push(`${d.label}: ${d.value}`);
    }
  }
  if (opts.cta && ctaUrl) {
    textLines.push('', `${opts.cta.label}: ${ctaUrl}`);
  }
  if (opts.footerNote) {
    textLines.push('', opts.footerNote);
  }
  textLines.push('', 'Medaase, The Sika Team');
  if (unsubUrl) {
    textLines.push(`Unsubscribe: ${unsubUrl}`);
  }
  const text = textLines.join('\n');

  assertNoSensitiveData(html, 'html');
  assertNoSensitiveData(text, 'text');

  return { subject, html, text, isSecurity: opts.isSecurity };
}
