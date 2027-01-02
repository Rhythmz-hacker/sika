import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface VerifyEmailData {
  fullName: string;
  verifyUrl: string;
}

export function renderVerifyEmail(data: VerifyEmailData): RenderedEmail {
  return renderSikaEmail({
    subject: 'Verify your Sika email address',
    greeting: 'Akwaaba',
    headline: 'Confirm your email address',
    paragraphs: [
      `Hi ${data.fullName}, please confirm your email address so we can keep your Sika account secure.`,
      'This link expires in 24 hours.',
    ],
    cta: { label: 'Verify email address', url: data.verifyUrl },
    footerNote: 'If you did not create a Sika account, you can safely ignore this email.',
    isSecurity: true,
  });
}
