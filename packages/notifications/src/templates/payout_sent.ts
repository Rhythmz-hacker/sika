import { formatPesewasGhs, maskAccountNumber } from '../providers/validation.js';
import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface PayoutSentData {
  businessName: string;
  reference: string;
  amountMinor: number;
  accountLast4: string;
  payoutsUrl: string;
}

export function renderPayoutSent(data: PayoutSentData): RenderedEmail {
  return renderSikaEmail({
    subject: `Payout sent: ${formatPesewasGhs(data.amountMinor)}`,
    greeting: 'Medaase',
    headline: 'Your payout has been sent',
    paragraphs: [
      `A payout for ${data.businessName} has been completed to your settlement account.`,
    ],
    details: [
      { label: 'Amount', value: formatPesewasGhs(data.amountMinor) },
      { label: 'Reference', value: data.reference },
      { label: 'Destination', value: maskAccountNumber(data.accountLast4) },
    ],
    cta: { label: 'View payouts', url: data.payoutsUrl },
    isSecurity: true,
  });
}
