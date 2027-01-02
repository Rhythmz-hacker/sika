import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface PasswordResetData {
  fullName: string;
  resetUrl: string;
}

export function renderPasswordReset(data: PasswordResetData): RenderedEmail {
  return renderSikaEmail({
    subject: 'Reset your Sika password',
    greeting: 'Akwaaba',
    headline: 'Password reset request',
    paragraphs: [
      `Hi ${data.fullName}, we received a request to reset your Sika password.`,
      'This single-use link expires in 30 minutes.',
    ],
    cta: { label: 'Reset password', url: data.resetUrl },
    footerNote: 'If you did not request a password reset, you can ignore this message.',
    isSecurity: true,
  });
}
