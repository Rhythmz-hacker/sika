import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface DeveloperInvitedData {
  businessName: string;
  invitedByName: string;
  consoleUrl: string;
}

export function renderDeveloperInvited(data: DeveloperInvitedData): RenderedEmail {
  return renderSikaEmail({
    subject: `You were invited to ${data.businessName} on Sika`,
    greeting: 'Akwaaba',
    headline: 'Developer workspace invite',
    paragraphs: [
      `${data.invitedByName} invited you as a developer on ${data.businessName}. You can manage API keys and webhooks for this business.`,
    ],
    cta: { label: 'Open developer console', url: data.consoleUrl },
    isSecurity: true,
  });
}
