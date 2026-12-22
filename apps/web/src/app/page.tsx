import Link from 'next/link';
import { AdinkraDiamond, KenteStripe, SikaCard } from '@sika/ui';

export default function HomePage() {
  return (
    <div className="min-h-screen flex flex-col">
      <KenteStripe />
      <header className="max-w-6xl w-full mx-auto px-4 sm:px-6 py-5 flex items-center justify-between gap-4">
        <Link href="/" className="flex items-center gap-2.5 text-2xl font-bold tracking-tight" style={{ color: '#0F3D2E' }}>
          <AdinkraDiamond size={24} />
          <span>Sika</span>
        </Link>
        <nav className="flex items-center gap-3">
          <Link
            href="/login"
            className="min-h-[44px] px-4 py-2.5 rounded-xl font-semibold text-sm flex items-center border"
            style={{ borderColor: '#CBBCA2', color: '#14201B' }}
          >
            Sign in
          </Link>
          <Link
            href="/signup"
            className="min-h-[44px] px-5 py-2.5 rounded-xl font-semibold text-sm flex items-center"
            style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}
          >
            Create account
          </Link>
        </nav>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-10 sm:py-16 space-y-12">
        <section className="max-w-3xl space-y-5">
          <p className="text-sm font-semibold uppercase tracking-widest" style={{ color: '#B4442B' }}>
            Akwaaba — Built for Ghana
          </p>
          <h1 className="text-4xl sm:text-6xl font-bold leading-tight">
            One gateway for <span className="font-accent" style={{ color: '#0F3D2E' }}>every cedi</span> you collect.
          </h1>
          <p className="text-lg opacity-85 max-w-2xl">
            Accept MTN MoMo, Telecel Cash, AT Money, and Visa/Mastercard with instant account name lookup, balanced double-entry ledgers, and reliable payouts.
          </p>
          <div className="flex flex-wrap gap-3 pt-2">
            <Link
              href="/signup"
              className="min-h-[44px] px-6 py-3 rounded-xl font-semibold text-base inline-flex items-center"
              style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}
            >
              Start in Test Mode
            </Link>
            <Link
              href="/login"
              className="min-h-[44px] px-6 py-3 rounded-xl font-semibold text-base inline-flex items-center border"
              style={{ borderColor: '#0F3D2E', color: '#0F3D2E' }}
            >
              Merchant Dashboard
            </Link>
          </div>
        </section>

        <section className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <SikaCard>
            <h2 className="text-lg font-bold mb-1" style={{ color: '#0F3D2E' }}>
              Mobile Money First
            </h2>
            <p className="text-sm opacity-80">
              MTN MoMo, Telecel Cash, and AT Money with automatic account holder name confirmation before any debit.
            </p>
          </SikaCard>
          <SikaCard>
            <h2 className="text-lg font-bold mb-1" style={{ color: '#23305C' }}>
              Ledger-First Truth
            </h2>
            <p className="text-sm opacity-80">
              Every pesewa is tracked in an immutable double-entry PostgreSQL ledger with idempotency keys on every write.
            </p>
          </SikaCard>
          <SikaCard>
            <h2 className="text-lg font-bold mb-1" style={{ color: '#B4442B' }}>
              Instant Sandbox
            </h2>
            <p className="text-sm opacity-80">
              Sign up in 4 steps and get test API keys immediately—simulate approvals, declines, and late callbacks safely.
            </p>
          </SikaCard>
        </section>
      </main>
    </div>
  );
}
