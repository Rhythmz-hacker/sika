import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface DeveloperOwnerAcceptedData {
  businessName: string;
  ownerName: string;
  consoleUrl: string;
}

export function renderDeveloperOwnerAccepted(data: DeveloperOwnerAcceptedData): RenderedEmail {
  return renderSikaEmail({
    subject: `${data.ownerName} accepted the go-live handover`,
    greeting: 'Medaase',
    headline: 'Business owner accepted handover',
    paragraphs: [
      `${data.ownerName} accepted ownership of the go-live process for ${data.businessName}.`,
    ],
    cta: { label: 'View project status', url: data.consoleUrl },
    isSecurity: true,
  });
}
