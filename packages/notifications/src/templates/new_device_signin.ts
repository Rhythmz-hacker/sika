import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface NewDeviceSigninData {
  fullName: string;
  device: string;
  location: string;
  time: string;
  notYouUrl: string;
}

export function renderNewDeviceSignin(data: NewDeviceSigninData): RenderedEmail {
  return renderSikaEmail({
    subject: 'New sign-in to your Sika account',
    greeting: 'Akwaaba',
    headline: 'New device signed in',
    paragraphs: [
      `Hi ${data.fullName}, we noticed a new sign-in to your Sika account.`,
    ],
    details: [
      { label: 'Device', value: data.device },
      { label: 'Approx. location', value: data.location },
      { label: 'Time', value: data.time },
    ],
    cta: { label: "Wasn't you? Secure account", url: data.notYouUrl },
    footerNote: 'If this was you, no action is needed.',
    isSecurity: true,
  });
}
