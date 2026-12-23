import { formatPesewasGhs } from '../providers/validation.js';
import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface RefundProcessedData {
  businessName: string;
  refundReference: string;
  paymentReference: string;
  amountMinor: number;
  paymentsUrl: string;
}

export function renderRefundProcessed(data: RefundProcessedData): RenderedEmail {
  return renderSikaEmail({
    subject: `Refund processed: ${formatPesewasGhs(data.amountMinor)}`,
    greeting: 'Medaase',
    headline: 'Refund completed',
    paragraphs: [
      `A refund for ${data.businessName} has been processed.`,
    ],
    details: [
      { label: 'Amount', value: formatPesewasGhs(data.amountMinor) },
      { label: 'Refund ref', value: data.refundReference },
      { label: 'Payment ref', value: data.paymentReference },
    ],
    cta: { label: 'View payment', url: data.paymentsUrl },
    isSecurity: true,
  });
}
