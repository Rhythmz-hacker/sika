import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface KycDocumentNeedsFixingData {
  businessName: string;
  documentType: string;
  reason: string;
  activateUrl: string;
}

export function renderKycDocumentNeedsFixing(data: KycDocumentNeedsFixingData): RenderedEmail {
  return renderSikaEmail({
    subject: 'Action needed on your Sika verification document',
    greeting: 'Akwaaba',
    headline: 'A document needs updating',
    paragraphs: [
      `Your ${data.documentType} for ${data.businessName} needs to be re-uploaded before we can approve live payments.`,
    ],
    details: [
      { label: 'Document', value: data.documentType },
      { label: 'Reason', value: data.reason },
    ],
    cta: { label: 'Upload replacement', url: data.activateUrl },
    isSecurity: true,
  });
}
