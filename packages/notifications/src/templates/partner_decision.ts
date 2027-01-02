import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface PartnerDecisionData {
  companyName: string;
  decision: 'approved' | 'rejected';
  reason: string;
  appUrl: string;
}

export function renderPartnerDecision(data: PartnerDecisionData): RenderedEmail {
  const approved = data.decision === 'approved';
  return renderSikaEmail({
    subject: approved
      ? 'Ayekoo! Your Sika partner application is approved'
      : 'Update on your Sika partner application',
    greeting: approved ? 'Ayekoo' : 'Akwaaba',
    headline: approved ? 'Partner application approved' : 'Partner application update',
    paragraphs: [
      approved
        ? `Your partner application for ${data.companyName} has been approved.`
        : `Your partner application for ${data.companyName} was not approved at this time.`,
    ],
    details: [{ label: 'Notes', value: data.reason }],
    cta: { label: 'Open Sika', url: data.appUrl },
    isSecurity: true,
  });
}
