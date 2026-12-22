import Link from 'next/link';
import { AdinkraDiamond, KenteStripe, SikaCard } from '@sika/ui';

export default function HomePage() {
  return (
    <div className="min-h-screen flex flex-col" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <KenteStripe />
      <header className="max-w-6xl w-full mx-auto px-4 sm:px-6 py-5 flex flex-wrap items-center justify-between gap-4">
        <Link
          href="/"
          className="flex items-center gap-2.5 text-2xl font-bold tracking-tight min-h-[44px]"
          style={{ color: '#0F3D2E' }}
        >
          <AdinkraDiamond size={24} />
          <span>Sika</span>
        </Link>
        <nav aria-label="Primary" className="flex flex-wrap items-center gap-3">
          <Link
            href="/developers"
            className="min-h-[44px] px-4 py-2.5 rounded-xl font-semibold text-sm flex items-center hover:underline"
            style={{ color: '#14201B' }}
          >
            Developers
          </Link>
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

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-10 sm:py-16 space-y-16">
        <section className="max-w-3xl space-y-5">
          <p className="text-sm font-semibold uppercase tracking-widest" style={{ color: '#9E3822' }}>
            Akwaaba — Built for Ghana
          </p>
          <h1 className="text-4xl sm:text-6xl font-bold leading-tight">
            One gateway for <span className="font-accent italic" style={{ color: '#0F3D2E' }}>every cedi</span> you collect.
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
              href="/developers"
              className="min-h-[44px] px-6 py-3 rounded-xl font-semibold text-base inline-flex items-center border"
              style={{ borderColor: '#0F3D2E', color: '#0F3D2E' }}
            >
              Read API Docs
            </Link>
          </div>
        </section>

        <section aria-label="Platform capabilities" className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <SikaCard>
            <h2 className="text-lg font-bold mb-1" style={{ color: '#0F3D2E' }}>
              Mobile Money First
            </h2>
            <p className="text-sm opacity-85">
              MTN MoMo, Telecel Cash, and AT Money with automatic account holder name confirmation before any debit.
            </p>
          </SikaCard>
          <SikaCard>
            <h2 className="text-lg font-bold mb-1" style={{ color: '#23305C' }}>
              Ledger-First Truth
            </h2>
            <p className="text-sm opacity-85">
              Every pesewa is tracked in an immutable double-entry PostgreSQL ledger with idempotency keys on every write.
            </p>
          </SikaCard>
          <SikaCard>
            <h2 className="text-lg font-bold mb-1" style={{ color: '#9E3822' }}>
              Instant Sandbox
            </h2>
            <p className="text-sm opacity-85">
              Sign up in 4 steps and get test API keys immediately—simulate approvals, declines, and late callbacks safely.
            </p>
          </SikaCard>
        </section>

        <section aria-label="Pricing" className="grid grid-cols-1 md:grid-cols-2 gap-6 items-stretch">
          <SikaCard className="space-y-3">
            <p className="text-xs font-bold uppercase tracking-wider" style={{ color: '#23305C' }}>
              Transparent Pricing
            </p>
            <h2 className="text-2xl font-bold">Mobile Money &amp; Cards</h2>
            <p className="text-3xl font-extrabold" style={{ color: '#0F3D2E' }}>
              1.95% <span className="text-sm font-normal opacity-80">per successful collection</span>
            </p>
            <ul className="text-sm space-y-1.5 opacity-85">
              <li>• Integer pesewa rounding (round half up, min ₵0.50)</li>
              <li>• Zero setup fees or monthly platform fees</li>
              <li>• Free instant test mode sandbox</li>
            </ul>
          </SikaCard>

          <SikaCard className="space-y-3">
            <p className="text-xs font-bold uppercase tracking-wider" style={{ color: '#9E3822' }}>
              For Developers
            </p>
            <h2 className="text-2xl font-bold">Ship in minutes</h2>
            <p className="text-sm opacity-85">
              One REST API for all Ghanaian payment rails, signed HMAC-SHA256 webhooks, and deterministic sandbox test numbers.
            </p>
            <div className="pt-2">
              <Link
                href="/developers"
                className="min-h-[44px] px-5 py-2.5 rounded-xl font-semibold text-sm inline-flex items-center"
                style={{ backgroundColor: '#23305C', color: '#F3EBDD' }}
              >
                Explore Developer Portal →
              </Link>
            </div>
          </SikaCard>
        </section>
      </main>

      <footer className="border-t py-6 px-4 sm:px-6 text-xs" style={{ borderColor: '#DDD2BE' }}>
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <span>© 2026 Sika Payments Ghana. Medaase for building with us.</span>
          <div className="flex gap-4">
            <Link href="/developers" className="underline min-h-[44px] flex items-center">
              API &amp; Sandbox
            </Link>
            <Link href="/signup" className="underline min-h-[44px] flex items-center">
              Merchant Sign-up
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
