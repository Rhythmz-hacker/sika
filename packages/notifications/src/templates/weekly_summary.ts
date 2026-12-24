import { formatPesewasGhs } from '../providers/validation.js';
import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface WeeklySummaryData {
  businessName: string;
  periodLabel: string;
  totalVolumeMinor: number;
  paymentCount: number;
  dashboardUrl: string;
  unsubscribeUrl: string;
}

export function renderWeeklySummary(data: WeeklySummaryData): RenderedEmail {
  return renderSikaEmail({
    subject: `Your Sika weekly summary (${data.periodLabel})`,
    greeting: 'Akwaaba',
    headline: `Weekly summary for ${data.businessName}`,
    paragraphs: [
      `Here is how ${data.businessName} performed during ${data.periodLabel}.`,
    ],
    details: [
      { label: 'Total volume', value: formatPesewasGhs(data.totalVolumeMinor) },
      { label: 'Successful payments', value: String(data.paymentCount) },
    ],
    cta: { label: 'Open dashboard', url: data.dashboardUrl },
    unsubscribeUrl: data.unsubscribeUrl,
    isSecurity: false,
  });
}
