import { renderApiKeyCreated } from './api_key_created.js';
import { renderCustomerPaymentReceipt } from './customer_payment_receipt.js';
import { renderDeveloperInvited } from './developer_invited.js';
import { renderDeveloperOwnerAccepted } from './developer_owner_accepted.js';
import { renderDeveloperProjectLive } from './developer_project_live.js';
import { renderKycDocumentNeedsFixing } from './kyc_document_needs_fixing.js';
import { renderKycDocumentsReceived } from './kyc_documents_received.js';
import type { RenderedEmail } from './layout.js';
import { renderMerchantApprovedLive } from './merchant_approved_live.js';
import { renderMerchantWelcome } from './merchant_welcome.js';
import { renderNewDeviceSignin } from './new_device_signin.js';
import { renderPartnerApplicationReceived } from './partner_application_received.js';
import { renderPartnerDecision } from './partner_decision.js';
import { renderPasswordChanged } from './password_changed.js';
import { renderPasswordReset } from './password_reset.js';
import { renderPayoutFailed } from './payout_failed.js';
import { renderPayoutSent } from './payout_sent.js';
import { renderRefundProcessed } from './refund_processed.js';
import { renderStaffApprovalWaiting } from './staff_approval_waiting.js';
import { renderStaffDeactivated } from './staff_deactivated.js';
import { renderStaffInvite } from './staff_invite.js';
import { renderStaffProviderDown } from './staff_provider_down.js';
import { renderStaffReconciliationMismatch } from './staff_reconciliation_mismatch.js';
import { renderStaffRoleChanged } from './staff_role_changed.js';
import { renderVerifyEmail } from './verify_email.js';
import { renderWebhookFailing } from './webhook_failing.js';
import { renderWeeklySummary } from './weekly_summary.js';

export type EmailTemplateKey =
  | 'verify_email'
  | 'password_reset'
  | 'password_changed'
  | 'new_device_signin'
  | 'staff_invite'
  | 'staff_role_changed'
  | 'staff_deactivated'
  | 'merchant_welcome'
  | 'kyc_documents_received'
  | 'kyc_document_needs_fixing'
  | 'merchant_approved_live'
  | 'payout_sent'
  | 'payout_failed'
  | 'refund_processed'
  | 'api_key_created'
  | 'webhook_failing'
  | 'weekly_summary'
  | 'developer_invited'
  | 'developer_owner_accepted'
  | 'developer_project_live'
  | 'partner_application_received'
  | 'partner_decision'
  | 'staff_approval_waiting'
  | 'staff_reconciliation_mismatch'
  | 'staff_provider_down'
  | 'customer_payment_receipt';

export const SECURITY_EMAIL_TEMPLATES = new Set<EmailTemplateKey>([
  'verify_email',
  'password_reset',
  'password_changed',
  'new_device_signin',
  'staff_invite',
  'staff_role_changed',
  'staff_deactivated',
]);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const RENDERERS: Record<EmailTemplateKey, (data: any) => RenderedEmail> = {
  verify_email: renderVerifyEmail,
  password_reset: renderPasswordReset,
  password_changed: renderPasswordChanged,
  new_device_signin: renderNewDeviceSignin,
  staff_invite: renderStaffInvite,
  staff_role_changed: renderStaffRoleChanged,
  staff_deactivated: renderStaffDeactivated,
  merchant_welcome: renderMerchantWelcome,
  kyc_documents_received: renderKycDocumentsReceived,
  kyc_document_needs_fixing: renderKycDocumentNeedsFixing,
  merchant_approved_live: renderMerchantApprovedLive,
  payout_sent: renderPayoutSent,
  payout_failed: renderPayoutFailed,
  refund_processed: renderRefundProcessed,
  api_key_created: renderApiKeyCreated,
  webhook_failing: renderWebhookFailing,
  weekly_summary: renderWeeklySummary,
  developer_invited: renderDeveloperInvited,
  developer_owner_accepted: renderDeveloperOwnerAccepted,
  developer_project_live: renderDeveloperProjectLive,
  partner_application_received: renderPartnerApplicationReceived,
  partner_decision: renderPartnerDecision,
  staff_approval_waiting: renderStaffApprovalWaiting,
  staff_reconciliation_mismatch: renderStaffReconciliationMismatch,
  staff_provider_down: renderStaffProviderDown,
  customer_payment_receipt: renderCustomerPaymentReceipt,
};

export const SAMPLE_EMAIL_DATA: Record<EmailTemplateKey, Record<string, unknown>> = {
  verify_email: {
    fullName: 'Ama Serwaa',
    verifyUrl: 'https://sika.munpesa.com/verify-email?token=sample-token',
  },
  password_reset: {
    fullName: 'Ama Serwaa',
    resetUrl: 'https://sika.munpesa.com/reset-password?token=sample-token',
  },
  password_changed: {
    fullName: 'Ama Serwaa',
    changedAt: '23 Dec 2026, 16:00 GMT',
    securityUrl: 'https://sika.munpesa.com/dashboard/settings/security',
  },
  new_device_signin: {
    fullName: 'Ama Serwaa',
    device: 'Chrome on macOS',
    location: 'Accra, Ghana',
    time: '23 Dec 2026, 16:00 GMT',
    notYouUrl: 'https://sika.munpesa.com/dashboard/settings/security',
  },
  staff_invite: {
    fullName: 'Kwame Boateng',
    roles: ['finance'],
    inviteUrl: 'https://sika.munpesa.com/control/invite?token=sample-token',
  },
  staff_role_changed: {
    fullName: 'Kwame Boateng',
    roles: ['finance', 'ops_admin'],
    reason: 'Cross-team coverage',
    controlUrl: 'https://sika.munpesa.com/control',
  },
  staff_deactivated: {
    fullName: 'Kwame Boateng',
    reason: 'Role offboarding',
  },
  merchant_welcome: {
    businessName: "Afua's Kitchen",
    dashboardUrl: 'https://sika.munpesa.com/dashboard',
  },
  kyc_documents_received: {
    businessName: "Afua's Kitchen",
    documentCount: 3,
    dashboardUrl: 'https://sika.munpesa.com/dashboard/activate',
  },
  kyc_document_needs_fixing: {
    businessName: "Afua's Kitchen",
    documentType: 'Ghana Card (Front)',
    reason: 'Image edges were cropped; please upload a clear full photo.',
    activateUrl: 'https://sika.munpesa.com/dashboard/activate',
  },
  merchant_approved_live: {
    businessName: "Afua's Kitchen",
    dashboardUrl: 'https://sika.munpesa.com/dashboard',
  },
  payout_sent: {
    businessName: "Afua's Kitchen",
    reference: 'PO-2026-0091',
    amountMinor: 245000,
    accountLast4: '3456',
    payoutsUrl: 'https://sika.munpesa.com/dashboard/payouts',
  },
  payout_failed: {
    businessName: "Afua's Kitchen",
    reference: 'PO-2026-0092',
    amountMinor: 120000,
    accountLast4: '3456',
    reason: 'Receiving bank timed out',
    payoutsUrl: 'https://sika.munpesa.com/dashboard/payouts',
  },
  refund_processed: {
    businessName: "Afua's Kitchen",
    refundReference: 'RF-2026-0014',
    paymentReference: 'SK-2026-1042',
    amountMinor: 24500,
    paymentsUrl: 'https://sika.munpesa.com/dashboard/payments',
  },
  api_key_created: {
    businessName: "Afua's Kitchen",
    keyLabel: 'Checkout Backend',
    keyPrefix: 'sk_live_9f2a',
    mode: 'live',
    developersUrl: 'https://sika.munpesa.com/dashboard/developers',
  },
  webhook_failing: {
    businessName: "Afua's Kitchen",
    endpointUrl: 'https://shop.example.com/webhooks/sika',
    developersUrl: 'https://sika.munpesa.com/dashboard/developers',
  },
  weekly_summary: {
    businessName: "Afua's Kitchen",
    periodLabel: '16–22 Dec 2026',
    totalVolumeMinor: 1845000,
    paymentCount: 74,
    dashboardUrl: 'https://sika.munpesa.com/dashboard',
    unsubscribeUrl: 'https://sika.munpesa.com/unsubscribe?token=sample',
  },
  developer_invited: {
    businessName: "Afua's Kitchen",
    invitedByName: 'Afua Mensah',
    consoleUrl: 'https://sika.munpesa.com/console',
  },
  developer_owner_accepted: {
    businessName: "Afua's Kitchen",
    ownerName: 'Afua Mensah',
    consoleUrl: 'https://sika.munpesa.com/console',
  },
  developer_project_live: {
    businessName: "Afua's Kitchen",
    consoleUrl: 'https://sika.munpesa.com/console',
  },
  partner_application_received: {
    companyName: 'Accra Tech Partners',
    appUrl: 'https://sika.munpesa.com',
  },
  partner_decision: {
    companyName: 'Accra Tech Partners',
    decision: 'approved',
    reason: 'Meets partner integration criteria',
    appUrl: 'https://sika.munpesa.com',
  },
  staff_approval_waiting: {
    approvalType: 'payout',
    reference: 'PO-2026-0095',
    summary: 'GHS 15,000.00 payout awaiting second approval',
    controlUrl: 'https://sika.munpesa.com/control',
  },
  staff_reconciliation_mismatch: {
    provider: 'Paystack',
    batchDate: '2026-12-22',
    mismatchCount: 2,
    controlUrl: 'https://sika.munpesa.com/control',
  },
  staff_provider_down: {
    provider: 'MTN MoMo',
    detail: '5 consecutive collection timeouts',
    controlUrl: 'https://sika.munpesa.com/control',
  },
  customer_payment_receipt: {
    merchantName: "Afua's Kitchen",
    reference: 'SK-2026-1042',
    amountMinor: 24500,
    rail: 'MTN MoMo',
    paidAt: '23 Dec 2026, 15:40 GMT',
    unsubscribeUrl: 'https://sika.munpesa.com/unsubscribe?token=sample',
  },
};

export function isKnownEmailTemplate(key: string): key is EmailTemplateKey {
  return Object.prototype.hasOwnProperty.call(RENDERERS, key);
}

export function renderEmailTemplate(
  key: EmailTemplateKey,
  data: Record<string, unknown>,
): RenderedEmail {
  const renderer = RENDERERS[key];
  if (!renderer) {
    throw new Error(`Unknown email template: ${key}`);
  }
  return renderer(data);
}

export function listEmailTemplates(): Array<{
  key: EmailTemplateKey;
  isSecurity: boolean;
  sample: RenderedEmail;
}> {
  return (Object.keys(RENDERERS) as EmailTemplateKey[]).map((key) => ({
    key,
    isSecurity: SECURITY_EMAIL_TEMPLATES.has(key),
    sample: RENDERERS[key](SAMPLE_EMAIL_DATA[key]),
  }));
}
