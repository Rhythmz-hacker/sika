import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface StaffProviderDownData {
  provider: string;
  detail: string;
  controlUrl: string;
}

export function renderStaffProviderDown(data: StaffProviderDownData): RenderedEmail {
  return renderSikaEmail({
    subject: `Provider health alert: ${data.provider}`,
    greeting: 'Akwaaba',
    headline: `${data.provider} is reporting errors`,
    paragraphs: [
      'Provider health checks detected elevated failures or downtime.',
    ],
    details: [
      { label: 'Provider', value: data.provider },
      { label: 'Detail', value: data.detail },
    ],
    cta: { label: 'Check providers & routing', url: data.controlUrl },
    isSecurity: true,
  });
}
