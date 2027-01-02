import { renderSikaEmail, type RenderedEmail } from './layout.js';

export interface StaffApprovalWaitingData {
  approvalType: 'payout' | 'ledger_adjustment' | 'pricing' | 'feature_flag' | 'staff_role';
  reference: string;
  summary: string;
  controlUrl: string;
}

export function renderStaffApprovalWaiting(data: StaffApprovalWaitingData): RenderedEmail {
  return renderSikaEmail({
    subject: 'An approval is waiting for you in Sika Control',
    greeting: 'Akwaaba',
    headline: 'An approval is waiting for you',
    paragraphs: [
      'A maker-checker request needs a second staff approver in Sika Control.',
    ],
    details: [
      { label: 'Type', value: data.approvalType },
      { label: 'Reference', value: data.reference },
      { label: 'Summary', value: data.summary },
    ],
    cta: { label: 'Review in Sika Control', url: data.controlUrl },
    isSecurity: true,
  });
}
