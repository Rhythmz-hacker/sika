import type { Metadata } from 'next';
import Link from 'next/link';
import { KenteStripe, SikaCard } from '@sika/ui';

export const metadata: Metadata = {
  title: 'Privacy Policy (Draft)',
  description: 'Draft Sika Privacy Policy — needs legal review.',
};

export default function PrivacyPage() {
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
        <h1 className="text-3xl font-bold">Privacy Policy</h1>
        <SikaCard className="space-y-3 text-sm leading-relaxed">
          <p>
            <strong>Draft, needs legal review.</strong> Sika encrypts Ghana Card numbers and settlement account numbers with AES-256-GCM and never stores raw card numbers or CVV.
          </p>
          <p>
            KYC documents are stored in a private object storage bucket and accessed only via short-lived signed URLs by authorized compliance staff.
          </p>
        </SikaCard>
      </main>
    </div>
  );
}
