import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface DeveloperProjectLiveData {
  businessName: string;
  consoleUrl: string;
}

export function renderDeveloperProjectLive(data: DeveloperProjectLiveData): RenderedEmail {
  return renderSikaEmail({
    subject: `Ayekoo! ${data.businessName} is now live on Sika`,
    greeting: 'Ayekoo',
    headline: 'Your integration project is live',
    paragraphs: [
      `${data.businessName} has been approved for live payments. Live API keys and webhooks are now enabled.`,
    ],
    cta: { label: 'Open developer console', url: data.consoleUrl },
    isSecurity: true,
  });
}
