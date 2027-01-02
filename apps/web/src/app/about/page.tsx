import type { Metadata } from 'next';
import Link from 'next/link';
import { KenteStripe, SikaCard } from '@sika/ui';
import { SIKA_COMPANY } from '@/config/company';
import { SikaFooter } from '@/components/sika-footer';

export const metadata: Metadata = {
  title: 'About Sika',
  description:
    'About Sika Payment — Mobile Money and card payment aggregation for businesses in Ghana.',
};

export default function AboutPage() {
  const c = SIKA_COMPANY;
  return (
    <div className="min-h-[100dvh] flex flex-col" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <KenteStripe />
      <main className="flex-1 max-w-3xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        <Link href="/" className="text-sm font-semibold underline inline-flex items-center min-h-[44px]">
          ← Back to Sika
        </Link>
        <h1 className="text-3xl font-bold">About Sika</h1>
        <SikaCard className="text-sm leading-relaxed space-y-3">
          <p>
            Sika Payment
            {c.legalName && c.legalName !== 'Sika Payment' ? (
              <>
                , operated by <strong>{c.legalName}</strong>,
              </>
            ) : null}{' '}
            is a Ghanaian payment aggregation platform that helps businesses and developers accept MTN MoMo, Telecel Cash, AT Money, and cards through one clean API and merchant dashboard, backed by a double-entry ledger in pesewas. All payments are processed by licensed payment service providers, and Sika never stores card numbers or CVV.
          </p>
        </SikaCard>
      </main>
      <SikaFooter />
    </div>
  );
}
