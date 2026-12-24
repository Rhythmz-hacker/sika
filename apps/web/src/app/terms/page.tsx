import type { Metadata } from 'next';
import Link from 'next/link';
import { KenteStripe, SikaCard } from '@sika/ui';

export const metadata: Metadata = {
  title: 'Terms of Service (Draft)',
  description: 'Draft Sika Terms of Service — needs legal review.',
};

export default function TermsPage() {
  return (
    <div className="min-h-screen" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <KenteStripe />
      <main className="max-w-3xl mx-auto p-6 space-y-6">
        <Link href="/" className="text-sm font-semibold underline inline-flex items-center min-h-[44px]">
          ← Back to Sika
        </Link>
        <div className="inline-block px-3 py-1 rounded-full text-xs font-bold" style={{ backgroundColor: '#E2A72E', color: '#14201B' }}>
          Draft — needs legal review
        </div>
        <h1 className="text-3xl font-bold">Terms of Service</h1>
        <SikaCard className="space-y-3 text-sm leading-relaxed">
          <p>
            <strong>Draft, needs legal review.</strong> These terms govern merchant use of the Sika payment aggregation gateway in Ghana.
          </p>
          <p>
            1. Test mode (<code>livemode=false</code>) is strictly for integration testing and never processes real Ghana cedis.
          </p>
          <p>
            2. Live processing requires completed KYC verification and approval. Payouts are subject to reserve holds and 48-hour cooldowns on new payout accounts.
          </p>
        </SikaCard>
      </main>
    </div>
  );
}
