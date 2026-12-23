import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface StaffRoleChangedData {
  fullName: string;
  roles: string[];
  reason: string;
  controlUrl: string;
}

export function renderStaffRoleChanged(data: StaffRoleChangedData): RenderedEmail {
  return renderSikaEmail({
    subject: 'Your Sika Control roles were updated',
    greeting: 'Akwaaba',
    headline: 'Staff roles updated',
    paragraphs: [
      `Hi ${data.fullName}, a Super Admin updated your Sika Control roles. Your existing sessions were signed out so the new permissions apply immediately.`,
    ],
    details: [
      { label: 'Current roles', value: data.roles.join(', ') },
      { label: 'Reason', value: data.reason },
    ],
    cta: { label: 'Open Sika Control', url: data.controlUrl },
    isSecurity: true,
  });
}
