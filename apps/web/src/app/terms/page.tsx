import type { Metadata } from 'next';
import Link from 'next/link';
import { CURRENT_LEGAL_VERSIONS } from '@sika/shared/legal';
import { KenteStripe, SikaCard } from '@sika/ui';
import { SIKA_COMPANY } from '@/config/company';
import { SikaFooter } from '@/components/sika-footer';

export const metadata: Metadata = {
  title: 'Terms of Service',
  description:
    'Merchant and Developer Terms of Service for Sika Payment in the Republic of Ghana.',
};

export default function TermsPage() {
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
            Version {CURRENT_LEGAL_VERSIONS.terms} · Last updated: 2 January 2027
          </p>
          <h1 className="text-3xl font-bold mt-1">Terms of Service</h1>
        </div>

        <SikaCard className="space-y-5 text-sm leading-relaxed">
          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">1. Definitions</h2>
            <p>
              &ldquo;Sika&rdquo; means <strong>{c.legalName || 'Sika Payment'}</strong>
              {c.regNumber ? (
                <>
                  {' '}(Registration No. <strong>{c.regNumber}</strong>)
                </>
              ) : null}
              {c.address ? (
                <>
                  , located at <strong>{c.address}</strong>
                </>
              ) : null}
              . &ldquo;Merchant&rdquo; means a business using Sika to accept payments. &ldquo;Developer&rdquo; means a technical user integrating Sika&rsquo;s APIs. Payments are processed by licensed payment service providers.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">2. Eligibility &amp; Account Registration</h2>
            <p>
              You must be at least 18 years old and authorized to act for your business. You must provide accurate registration details and keep your contact and payout information up to date.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">3. Verification (KYC/KYB) &amp; Right to Refuse or Suspend</h2>
            <p>
              Live payment processing requires completed KYC/KYB verification (including Ghana Card, business registration where applicable, and verified payout account). Sika may refuse, restrict, or suspend an account if verification fails, risk thresholds are breached, or illegal activity is suspected.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">4. Test Mode vs Live Mode</h2>
            <p>
              Test mode (<code>livemode=false</code>) uses sandbox keys (<code>sk_test_</code> / <code>pk_test_</code>) for integration testing only and never moves real funds. Live mode (<code>livemode=true</code>) is enabled only after KYC/KYB approval.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">5. Merchant Obligations &amp; Prohibited Activities</h2>
            <p>
              Merchants must clearly describe goods/services, honour customer refunds, and never use Sika for unlawful or prohibited businesses, including fraud, unlicensed financial schemes, illegal gambling, counterfeit goods, narcotics, weapons, or money laundering.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">6. Fees</h2>
            <p>
              Transaction and payout fees apply as agreed in your Sika account and pricing schedule, calculated in integer pesewas and deducted at settlement.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">7. Settlement &amp; Payouts</h2>
            <p>
              Settlements follow your configured schedule (such as T+1). New merchants may be subject to an initial settlement hold, rolling reserves, dual-approval thresholds, and a 48-hour payout cooldown after changing bank or Mobile Money payout details.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">8. Refunds, Reversals, Disputes &amp; Chargebacks</h2>
            <p>
              Merchants are responsible for refunds, reversals, and customer disputes/chargebacks. When a dispute arises, Sika may place a hold for the disputed amount while evidence is reviewed. See our{' '}
              <Link href="/refunds" className="underline font-semibold">Refund &amp; Dispute Policy</Link>.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">9. API &amp; Developer Terms</h2>
            <p>
              Developers must protect secret keys (<code>sk_*</code>), verify webhook signatures, and respect API rate limits. Developers never hold merchant funds; live API access always belongs to an approved Merchant account.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">10. Data Protection</h2>
            <p>
              Both parties must comply with Ghana&rsquo;s Data Protection Act, 2012 (Act 843). Our data practices are set out in our{' '}
              <Link href="/privacy" className="underline font-semibold">Privacy Policy</Link>.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">11. Security Responsibilities</h2>
            <p>
              You are responsible for safeguarding your login credentials, devices, OTPs, and API keys, and must notify Sika immediately
              {c.supportEmail ? (
                <>
                  {' '}at <strong>{c.supportEmail}</strong>
                </>
              ) : (
                <> via our Contact page</>
              )}{' '}
              of any suspected compromise.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">12. Intellectual Property &amp; Confidentiality</h2>
            <p>
              Sika retains all rights in its platform, brand, SDKs, and documentation. Each party will keep the other&rsquo;s non-public business and technical information confidential.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">13. Service Availability</h2>
            <p>
              Sika strives for high availability but does not guarantee uninterrupted service, as Mobile Money networks and banking rails may experience maintenance or outages. Live status is published on our{' '}
              <Link href="/status" className="underline font-semibold">Status Page</Link>.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">14. Limitation of Liability &amp; Indemnity</h2>
            <p>
              To the extent permitted by Ghanaian law, Sika is not liable for indirect or consequential losses, and total aggregate liability is capped at fees paid to Sika in the preceding 3 months. You indemnify Sika against claims arising from your breach of these Terms, unlawful sales, or chargebacks.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">15. Termination &amp; Changes to Terms</h2>
            <p>
              Either party may terminate by notice, subject to settling pending obligations and chargeback windows. We may update these Terms and will notify existing users and prompt re-acceptance on sign-in.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">16. Governing Law, Disputes &amp; Contact</h2>
            <p>
              These Terms are governed by the laws of the <strong>Republic of Ghana</strong>. Disputes will first be addressed through good-faith negotiation and, if unresolved, submitted to the courts of Ghana.
              {c.legalEmail ? (
                <>
                  {' '}Legal notices: <strong>{c.legalEmail}</strong>.
                </>
              ) : null}
              {c.supportEmail ? (
                <>
                  {' '}Support: <strong>{c.supportEmail}</strong>.
                </>
              ) : null}
            </p>
          </section>
        </SikaCard>
      </main>
      <SikaFooter />
    </div>
  );
}
