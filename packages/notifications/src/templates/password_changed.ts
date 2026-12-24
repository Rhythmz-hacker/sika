import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface PasswordChangedData {
  fullName: string;
  changedAt: string;
  securityUrl: string;
}

export function renderPasswordChanged(data: PasswordChangedData): RenderedEmail {
  return renderSikaEmail({
    subject: 'Your Sika password was changed',
    greeting: 'Akwaaba',
    headline: 'Your password was changed',
    paragraphs: [
      `Hi ${data.fullName}, your Sika password was just changed and all other active sessions were signed out.`,
    ],
    details: [{ label: 'Time', value: data.changedAt }],
    cta: { label: 'Review account security', url: data.securityUrl },
    footerNote: 'If you did not make this change, contact Sika support immediately.',
    isSecurity: true,
  });
}
