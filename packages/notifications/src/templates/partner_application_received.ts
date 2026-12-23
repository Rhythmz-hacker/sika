import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface PartnerApplicationReceivedData {
  companyName: string;
  appUrl: string;
}

export function renderPartnerApplicationReceived(
  data: PartnerApplicationReceivedData,
): RenderedEmail {
  return renderSikaEmail({
    subject: 'We received your Sika partner application',
    greeting: 'Medaase',
    headline: 'Partner application received',
    paragraphs: [
      `Thank you for applying to the Sika Partner program for ${data.companyName}. Our partnerships team will review your application and respond shortly.`,
    ],
    cta: { label: 'Visit Sika', url: data.appUrl },
    isSecurity: true,
  });
}
