import type { Metadata } from 'next';
import Link from 'next/link';
import { CURRENT_LEGAL_VERSIONS } from '@sika/shared/legal';
import { KenteStripe, SikaCard } from '@sika/ui';
import { SIKA_COMPANY } from '@/config/company';
import { SikaFooter } from '@/components/sika-footer';

export const metadata: Metadata = {
  title: 'Privacy Policy',
  description:
    'How Sika Payment collects, processes, stores, and protects personal data under Ghana’s Data Protection Act, 2012 (Act 843).',
};

const RETENTION_YEARS = process.env.FINANCIAL_RECORD_RETENTION_YEARS ?? '7';

export default function PrivacyPage() {
  const c = SIKA_COMPANY;
  return (
    <div className="min-h-[100dvh] flex flex-col" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <KenteStripe />
      <main className="flex-1 max-w-3xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        <Link href="/" className="text-sm font-semibold underline inline-flex items-center min-h-[44px]">
          ← Back to Sika
        </Link>
        <div>
          <p className="text-xs font-mono uppercase opacity-75">
            Version {CURRENT_LEGAL_VERSIONS.privacy} · Last updated: 2 January 2027
          </p>
          <h1 className="text-3xl font-bold mt-1">Privacy Policy</h1>
        </div>

        <SikaCard className="space-y-6 text-sm leading-relaxed">
          <section className="space-y-2">
            <h2 className="text-lg font-bold">1. Who We Are</h2>
            <p>
              This Privacy Policy explains how <strong>Sika Payment</strong> (&ldquo;Sika&rdquo;, &ldquo;we&rdquo;, &ldquo;us&rdquo;)
              {c.legalName ? (
                <>
                  , operated by <strong>{c.legalName}</strong>
                </>
              ) : null}
              {c.regNumber ? (
                <>
                  {' '}(Company Registration No. <strong>{c.regNumber}</strong>)
                </>
              ) : null}
              {c.address ? (
                <>
                  , with registered office at <strong>{c.address}</strong>
                </>
              ) : null}
              , collects, uses, stores, and protects personal data.
            </p>
            {(c.dpcRegNumber || c.privacyEmail) && (
              <p>
                {c.dpcRegNumber ? (
                  <>
                    Data Protection Commission (Ghana) Registration No.: <strong>{c.dpcRegNumber}</strong>.{' '}
                  </>
                ) : null}
                {c.privacyEmail ? (
                  <>
                    For privacy questions or requests, contact our Data Protection Officer at{' '}
                    <strong>{c.privacyEmail}</strong>.
                  </>
                ) : null}
              </p>
            )}
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-bold">2. What Personal Data We Collect</h2>
            <ul className="list-disc pl-5 space-y-1.5">
              <li>
                <strong>Merchants &amp; Business Owners:</strong> full name, email address, Ghana phone number, business name and details, Ghana Card number and selfie for identity verification, GRA TIN, business registration documents, details of directors and beneficial owners, and settlement bank or Mobile Money account details.
              </li>
              <li>
                <strong>Developers:</strong> full name, email address, phone number, company or project name, and API usage logs.
              </li>
              <li>
                <strong>Paying Customers:</strong> Mobile Money phone number, account-holder name returned by the network for confirmation before payment, transaction amount, payment reference, and email address if provided for receipts.{' '}
                <strong>Card numbers and CVV are entered directly on our licensed payment processor&rsquo;s hosted page and are never stored by Sika.</strong>
              </li>
              <li>
                <strong>Website &amp; Dashboard Visitors:</strong> IP address, device type, browser type, essential session cookies, and security logs.
              </li>
              <li>
                <strong>Support Interactions:</strong> support tickets, attachments, email/SMS logs, and call notes recorded by our support team.
              </li>
            </ul>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-bold">3. Purpose &amp; Lawful Basis (Data Protection Act, 2012 (Act 843))</h2>
            <p>We process personal data only where we have a lawful basis under Ghana&rsquo;s Data Protection Act, 2012 (Act 843):</p>
            <ul className="list-disc pl-5 space-y-1.5">
              <li><strong>Performing our contract:</strong> creating merchant and developer accounts, routing payments through licensed payment service providers, settling payouts, and sending transaction receipts.</li>
              <li><strong>Legal obligations:</strong> identity verification (KYC/KYB), anti-money-laundering (AML) and counter-terrorist financing monitoring, fraud prevention, and statutory reporting.</li>
              <li><strong>Legitimate interests:</strong> platform security, rate limiting, service emails/SMS, troubleshooting, and product reliability.</li>
              <li><strong>Consent:</strong> optional marketing communications or non-essential cookies, which you may withdraw at any time.</li>
            </ul>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-bold">4. How We Process and Protect Data</h2>
            <ul className="list-disc pl-5 space-y-1.5">
              <li>All traffic is encrypted in transit using TLS, and sensitive fields (including Ghana Card numbers and settlement account numbers) are encrypted at rest with AES-256-GCM.</li>
              <li>Customer Mobile Money PINs and card CVVs never reach Sika&rsquo;s servers.</li>
              <li>Staff access is strictly role-based, requires multi-factor authentication, and every sensitive access or decision is recorded in immutable audit logs.</li>
              <li>We apply data minimisation, automated encrypted backups, and documented incident-response procedures, including prompt breach notification to the Data Protection Commission and affected individuals where required by law.</li>
            </ul>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-bold">5. Who We Share Data With</h2>
            <p>We never sell personal data. We share data only as necessary to deliver and secure the service:</p>
            <ul className="list-disc pl-5 space-y-1.5">
              <li>Licensed payment service providers, partner banks, and Mobile Money operators to process payments and settlements.</li>
              <li>Identity verification providers to verify Ghana Cards and business registrations.</li>
              <li>SMS, email, and cloud hosting providers operating under confidentiality and security obligations.</li>
              <li>Regulators (including the Bank of Ghana, Financial Intelligence Centre, and Data Protection Commission) and law enforcement when required by law.</li>
            </ul>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-bold">6. Storage Location &amp; Cross-Border Transfers</h2>
            <p>
              {c.serverLocation ? (
                <>
                  Primary servers and backups are hosted in <strong>{c.serverLocation}</strong>.{' '}
                </>
              ) : null}
              Where data is processed outside Ghana by a payment processor or infrastructure provider, we require contractual data-protection safeguards consistent with Act 843.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-bold">7. Data Retention</h2>
            <p>
              We retain financial transaction records, ledger entries, KYC/KYB files, and audit logs for at least <strong>{RETENTION_YEARS} years</strong> or as required by Ghanaian financial and anti-money-laundering laws. Other data (such as expired OTPs, temporary idempotency keys, and support logs) is kept only as long as needed for its purpose.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-bold">8. Your Rights</h2>
            <p>
              Under Act 843, you have the right to request access to your personal data, correction of inaccurate data, deletion where legally permitted (subject to mandatory financial record retention), objection to certain processing, withdrawal of consent, and to lodge a complaint with the Data Protection Commission of Ghana.
              {c.privacyEmail ? (
                <>
                  {' '}Send requests to <strong>{c.privacyEmail}</strong>; we respond within 30 days.
                </>
              ) : (
                <> You can submit requests through our Contact page; we respond within 30 days.</>
              )}
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-bold">9. Cookies</h2>
            <p>
              We use strictly necessary HttpOnly, Secure cookies for sign-in sessions, CSRF protection, and account security. We do not set advertising cookies without your explicit consent.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-bold">10. Children</h2>
            <p>
              Sika is designed for businesses and adults aged 18 and over. We do not knowingly collect personal data from anyone under 18.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-bold">11. Changes to This Policy</h2>
            <p>
              When we update this Privacy Policy, we publish the new version and date here and prompt signed-in merchants and developers to review and accept the updated version on their next sign-in.
            </p>
          </section>
        </SikaCard>
      </main>
      <SikaFooter />
    </div>
  );
}
