import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface StaffDeactivatedData {
  fullName: string;
  reason: string;
}

export function renderStaffDeactivated(data: StaffDeactivatedData): RenderedEmail {
  return renderSikaEmail({
    subject: 'Your Sika Control access was deactivated',
    greeting: 'Akwaaba',
    headline: 'Staff access deactivated',
    paragraphs: [
      `Hi ${data.fullName}, your Sika Control access has been deactivated and your active sessions have been signed out.`,
    ],
    details: [{ label: 'Reason', value: data.reason }],
    footerNote: 'If you believe this was in error, contact your Super Admin.',
    isSecurity: true,
  });
}
