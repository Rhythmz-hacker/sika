import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface StaffInviteData {
  fullName: string;
  roles: string[];
  inviteUrl: string;
}

export function renderStaffInvite(data: StaffInviteData): RenderedEmail {
  return renderSikaEmail({
    subject: 'You have been invited to Sika Control',
    greeting: 'Akwaaba',
    headline: 'Join the Sika Control team',
    paragraphs: [
      `Hi ${data.fullName}, you have been invited to Sika Control.`,
      'Confirm your phone number and set your password using the button below. This invite expires in 72 hours.',
    ],
    details: [{ label: 'Assigned roles', value: data.roles.join(', ') }],
    cta: { label: 'Accept staff invite', url: data.inviteUrl },
    footerNote: 'This invite is single-use and for internal staff access only.',
    isSecurity: true,
  });
}
