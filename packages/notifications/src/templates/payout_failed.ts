import { formatPesewasGhs, maskAccountNumber } from '../providers/validation.js';
import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface PayoutFailedData {
  businessName: string;
  reference: string;
  amountMinor: number;
  accountLast4: string;
  reason: string;
  payoutsUrl: string;
}

export function renderPayoutFailed(data: PayoutFailedData): RenderedEmail {
  return renderSikaEmail({
    subject: `Payout failed: ${data.reference}`,
    greeting: 'Akwaaba',
    headline: 'Your payout could not be completed',
    paragraphs: [
      `A payout for ${data.businessName} failed and the funds have been returned to your available balance.`,
    ],
    details: [
      { label: 'Amount', value: formatPesewasGhs(data.amountMinor) },
      { label: 'Reference', value: data.reference },
      { label: 'Destination', value: maskAccountNumber(data.accountLast4) },
      { label: 'Reason', value: data.reason },
    ],
    cta: { label: 'Check settlement account', url: data.payoutsUrl },
    isSecurity: true,
  });
}
