import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface StaffReconciliationMismatchData {
  provider: string;
  batchDate: string;
  mismatchCount: number;
  controlUrl: string;
}

export function renderStaffReconciliationMismatch(
  data: StaffReconciliationMismatchData,
): RenderedEmail {
  return renderSikaEmail({
    subject: `Reconciliation mismatch detected (${data.provider})`,
    greeting: 'Akwaaba',
    headline: 'Reconciliation mismatch alert',
    paragraphs: [
      'A settlement file mismatch requires finance review in Sika Control.',
    ],
    details: [
      { label: 'Provider', value: data.provider },
      { label: 'Date', value: data.batchDate },
      { label: 'Mismatches', value: String(data.mismatchCount) },
    ],
    cta: { label: 'Open reconciliation queue', url: data.controlUrl },
    isSecurity: true,
  });
}
