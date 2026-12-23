import { formatPesewasGhs } from '../providers/validation.js';
import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface CustomerPaymentReceiptData {
  merchantName: string;
  reference: string;
  amountMinor: number;
  rail: string;
  paidAt: string;
  unsubscribeUrl: string;
}

export function renderCustomerPaymentReceipt(
  data: CustomerPaymentReceiptData,
): RenderedEmail {
  return renderSikaEmail({
    subject: `Receipt from ${data.merchantName}: ${formatPesewasGhs(data.amountMinor)}`,
    greeting: 'Medaase',
    headline: `Payment receipt — ${data.merchantName}`,
    paragraphs: [
      `Thank you for your payment to ${data.merchantName} via Sika.`,
    ],
    details: [
      { label: 'Amount paid', value: formatPesewasGhs(data.amountMinor) },
      { label: 'Reference', value: data.reference },
      { label: 'Method', value: data.rail },
      { label: 'Date', value: data.paidAt },
    ],
    unsubscribeUrl: data.unsubscribeUrl,
    isSecurity: false,
  });
}
