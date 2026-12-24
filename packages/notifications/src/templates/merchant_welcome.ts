import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface MerchantWelcomeData {
  businessName: string;
  dashboardUrl: string;
}

export function renderMerchantWelcome(data: MerchantWelcomeData): RenderedEmail {
  return renderSikaEmail({
    subject: 'Akwaaba to Sika — your test account is ready',
    greeting: 'Akwaaba',
    headline: `Welcome, ${data.businessName}`,
    paragraphs: [
      'Your Sika merchant account is ready in test mode. You can generate test API keys, test MoMo and card flows in our sandbox, and submit your go-live checklist whenever you are ready.',
    ],
    cta: { label: 'Open merchant dashboard', url: data.dashboardUrl },
    isSecurity: true,
  });
}
