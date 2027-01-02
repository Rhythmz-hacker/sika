import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface MerchantApprovedLiveData {
  businessName: string;
  dashboardUrl: string;
}

export function renderMerchantApprovedLive(data: MerchantApprovedLiveData): RenderedEmail {
  return renderSikaEmail({
    subject: 'Ayekoo! Your Sika account is approved for live payments',
    greeting: 'Ayekoo',
    headline: `${data.businessName} is now live`,
    paragraphs: [
      'Your verification is complete. You can now switch to live mode, create live API keys, and accept real payments across Ghana.',
    ],
    cta: { label: 'Go to live dashboard', url: data.dashboardUrl },
    isSecurity: true,
  });
}
