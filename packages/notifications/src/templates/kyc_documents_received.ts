import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface KycDocumentsReceivedData {
  businessName: string;
  documentCount: number;
  dashboardUrl: string;
}

export function renderKycDocumentsReceived(data: KycDocumentsReceivedData): RenderedEmail {
  return renderSikaEmail({
    subject: 'We received your business verification documents',
    greeting: 'Medaase',
    headline: 'Documents received',
    paragraphs: [
      `Thank you for submitting verification documents for ${data.businessName}. Our compliance team is reviewing them and will notify you once complete.`,
    ],
    details: [{ label: 'Documents submitted', value: String(data.documentCount) }],
    cta: { label: 'View checklist status', url: data.dashboardUrl },
    isSecurity: true,
  });
}
