import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface WebhookFailingData {
  businessName: string;
  endpointUrl: string;
  developersUrl: string;
}

export function renderWebhookFailing(data: WebhookFailingData): RenderedEmail {
  return renderSikaEmail({
    subject: 'Webhook endpoint failing for 1 hour',
    greeting: 'Akwaaba',
    headline: 'Your webhook endpoint is failing',
    paragraphs: [
      `Sika has been unable to deliver webhook events for ${data.businessName} for the past hour. We will keep retrying with backoff.`,
    ],
    details: [{ label: 'Endpoint', value: data.endpointUrl }],
    cta: { label: 'Inspect webhook deliveries', url: data.developersUrl },
    isSecurity: true,
  });
}
