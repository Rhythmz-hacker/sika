import type { Metadata } from 'next';
import Link from 'next/link';
import { CURRENT_LEGAL_VERSIONS } from '@sika/shared/legal';
import { KenteStripe, SikaCard } from '@sika/ui';
import { SIKA_COMPANY } from '@/config/company';
import { SikaFooter } from '@/components/sika-footer';

export const metadata: Metadata = {
  title: 'Refund & Dispute Policy',
  description:
    'How refunds, reversals, and customer payment disputes are handled on Sika.',
};

export default function RefundsPage() {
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
            Version {CURRENT_LEGAL_VERSIONS.refunds} · Last updated: 2 January 2027
          </p>
          <h1 className="text-3xl font-bold mt-1">Refund &amp; Dispute Policy</h1>
        </div>

        <SikaCard className="space-y-4 text-sm leading-relaxed">
          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">1. Customer Refunds</h2>
            <p>
              Payments made through Sika are processed by licensed payment service providers on behalf of the merchant. If you are a customer seeking a refund for goods or services, please contact the merchant first with your payment reference (<code>SK-...</code>). Merchants can issue full or partial refunds directly from their Sika Dashboard or API.
            </p>
          </section>
          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">2. Refund Timelines</h2>
            <p>
              Once a merchant initiates a refund, Mobile Money refunds typically reflect within minutes to 24 hours, while card refunds typically reflect within 3 to 10 business days depending on the issuing bank.
            </p>
          </section>
          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">3. Debited but Unconfirmed Payments</h2>
            <p>
              If your Mobile Money wallet was debited but the merchant did not receive confirmation, Sika automatically queries the network and either completes the payment or triggers reversal. If funds have not returned after 24 hours, contact{' '}
              {c.supportEmail ? (
                <strong>{c.supportEmail}</strong>
              ) : (
                <>our support team via the Contact page</>
              )}{' '}
              with your phone number and transaction reference.
            </p>
          </section>
          <section className="space-y-1.5">
            <h2 className="text-lg font-bold">4. Disputes &amp; Evidence</h2>
            <p>
              Merchants receive immediate notification of any customer dispute or chargeback and may upload delivery receipts or customer communication on the payment detail page before the review deadline.
            </p>
          </section>
        </SikaCard>
      </main>
      <SikaFooter />
    </div>
  );
}
