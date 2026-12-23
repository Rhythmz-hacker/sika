import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface ApiKeyCreatedData {
  businessName: string;
  keyLabel: string;
  keyPrefix: string;
  mode: 'test' | 'live';
  developersUrl: string;
}

export function renderApiKeyCreated(data: ApiKeyCreatedData): RenderedEmail {
  return renderSikaEmail({
    subject: `New ${data.mode} API key created`,
    greeting: 'Akwaaba',
    headline: 'A new API key was created',
    paragraphs: [
      `A ${data.mode} API key was created for ${data.businessName}. For your security, secret keys are never sent by email.`,
    ],
    details: [
      { label: 'Label', value: data.keyLabel },
      { label: 'Prefix', value: `${data.keyPrefix}...` },
      { label: 'Environment', value: data.mode.toUpperCase() },
    ],
    cta: { label: 'Manage API keys', url: data.developersUrl },
    footerNote: 'If you did not create this key, revoke it immediately.',
    isSecurity: true,
  });
}
