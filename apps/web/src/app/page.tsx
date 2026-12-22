import Link from 'next/link';
import { AdinkraDiamond, KenteStripe, SikaCard } from '@sika/ui';

const MARQUEE_ITEMS = [
  'MTN MoMo',
  'Telecel Cash',
  'AT Money',
  'Visa & Mastercard',
  'Integer Pesewa Ledger',
  'Idempotent API',
  'Instant Name Lookup',
];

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
          <span className="sika-spin-adinkra inline-flex" aria-hidden="true">
            <AdinkraDiamond size={26} />
          </span>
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
            href="/contact"
            className="min-h-[44px] px-4 py-2.5 rounded-xl font-semibold text-sm flex items-center hover:underline"
            style={{ color: '#14201B' }}
          >
            Contact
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

      <main className="flex-1">
        {/* Hero with phone mock and floating alerts */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 py-10 sm:py-16 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          <div className="lg:col-span-7 space-y-5">
            <p className="text-sm font-semibold uppercase tracking-widest" style={{ color: '#9E3822' }}>
              Akwaaba — Built for Ghana
            </p>
            <h1 className="text-4xl sm:text-6xl font-bold leading-tight">
              Get paid the way{' '}
              <span className="relative inline-block font-accent italic" style={{ color: '#0F3D2E' }}>
                Ghana pays.
                <svg
                  aria-hidden="true"
                  viewBox="0 0 220 14"
                  className="absolute -bottom-2 left-0 w-full h-3 overflow-visible"
                >
                  <path
                    d="M2 10 Q 110 2 218 9"
                    fill="none"
                    stroke="#E2A72E"
                    strokeWidth="4"
                    strokeLinecap="round"
                    className="sika-drawn-underline"
                  />
                </svg>
              </span>
            </h1>
            <p className="text-lg opacity-85 max-w-2xl">
              Accept MTN MoMo, Telecel Cash, AT Money, and tokenized cards with instant account holder name confirmation, double-entry ledger truth, and reliable payouts.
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
          </div>

          <div className="lg:col-span-5 relative flex justify-center">
            <div
              className="w-full max-w-xs rounded-3xl p-5 border-2 shadow-lg space-y-4"
              style={{ backgroundColor: '#FFFFFF', borderColor: '#0F3D2E' }}
              aria-label="Mobile Money checkout preview"
            >
              <div className="flex items-center justify-between text-xs font-semibold" style={{ color: '#23305C' }}>
                <span>Afua&apos;s Kitchen</span>
                <span>MTN MoMo</span>
              </div>
              <div>
                <p className="text-xs opacity-70">Total due</p>
                <p className="text-3xl font-extrabold" style={{ color: '#0F3D2E' }}>
                  ₵245.00
                </p>
              </div>
              <div className="p-3 rounded-xl text-xs space-y-1" style={{ backgroundColor: '#F3EBDD' }}>
                <div className="font-semibold" style={{ color: '#0F3D2E' }}>
                  Account Verified
                </div>
                <div className="font-bold">AMA SERWAA MENSAH</div>
                <div className="opacity-75">+233 24 412 3456</div>
              </div>
              <div
                className="w-full py-2.5 rounded-xl text-center text-sm font-semibold"
                style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}
              >
                Approve prompt on phone
              </div>
            </div>

            <div
              className="sika-float hidden sm:block absolute -top-4 -left-4 px-3.5 py-2 rounded-xl text-xs font-bold shadow-md"
              style={{ backgroundColor: '#E2A72E', color: '#14201B' }}
            >
              +₵245.00 MoMo settled
            </div>
            <div
              className="sika-float-delay hidden sm:block absolute -bottom-4 -right-2 px-3.5 py-2 rounded-xl text-xs font-bold shadow-md"
              style={{ backgroundColor: '#23305C', color: '#F3EBDD' }}
            >
              Webhook 200 OK · HMAC verified
            </div>
          </div>
        </section>

        {/* Kente marquee band */}
        <section aria-label="Supported payment rails" className="border-y overflow-hidden py-3" style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD', borderColor: '#E2A72E' }}>
          <div className="sika-marquee-track gap-8 text-sm font-semibold tracking-wide">
            {[...MARQUEE_ITEMS, ...MARQUEE_ITEMS].map((item, idx) => (
              <span key={`${item}-${idx}`} className="inline-flex items-center gap-3 px-4 whitespace-nowrap">
                <span className="w-2 h-2 rounded-full" style={{ backgroundColor: '#E2A72E' }} aria-hidden="true" />
                {item}
              </span>
            ))}
          </div>
        </section>

        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-14 space-y-16">
          {/* Product cards */}
          <section aria-label="Products" className="space-y-6">
            <h2 className="text-2xl sm:text-3xl font-bold">Everything you need to collect and pay out</h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              <SikaCard>
                <h3 className="text-lg font-bold mb-1" style={{ color: '#0F3D2E' }}>
                  Mobile Money First API
                </h3>
                <p className="text-sm opacity-85">
                  MTN MoMo, Telecel Cash, and AT Money with automatic account holder name lookup before any debit.
                </p>
              </SikaCard>
              <SikaCard>
                <h3 className="text-lg font-bold mb-1" style={{ color: '#23305C' }}>
                  Payment Links
                </h3>
                <p className="text-sm opacity-85">
                  Share a link on WhatsApp or Instagram and collect pesewas without writing a single line of code.
                </p>
              </SikaCard>
              <SikaCard>
                <h3 className="text-lg font-bold mb-1" style={{ color: '#9E3822' }}>
                  Verified Payouts
                </h3>
                <p className="text-sm opacity-85">
                  Settle to Ghanaian bank accounts or MoMo wallets with maker-checker approval and 48h account change protection.
                </p>
              </SikaCard>
            </div>
          </section>

          {/* Three steps */}
          <section aria-label="How it works" className="space-y-6">
            <h2 className="text-2xl sm:text-3xl font-bold">Live in three steps</h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              <SikaCard>
                <div className="text-xs font-bold uppercase mb-1" style={{ color: '#9E3822' }}>Step 1</div>
                <h3 className="font-bold text-base mb-1">Sign up in 4 steps</h3>
                <p className="text-sm opacity-85">Create your account, add business details, verify your payout wallet, and enter Test Mode.</p>
              </SikaCard>
              <SikaCard>
                <div className="text-xs font-bold uppercase mb-1" style={{ color: '#9E3822' }}>Step 2</div>
                <h3 className="font-bold text-base mb-1">Test with sandbox wallets</h3>
                <p className="text-sm opacity-85">Use deterministic MoMo numbers to test approvals, declines, insufficient funds, and timeouts.</p>
              </SikaCard>
              <SikaCard>
                <div className="text-xs font-bold uppercase mb-1" style={{ color: '#9E3822' }}>Step 3</div>
                <h3 className="font-bold text-base mb-1">Go live after KYC</h3>
                <p className="text-sm opacity-85">Upload Ghana Card &amp; business docs once; switch to live keys with zero code changes.</p>
              </SikaCard>
            </div>
          </section>

          {/* Trust & Pricing */}
          <section aria-label="Trust and pricing" className="grid grid-cols-1 md:grid-cols-2 gap-6 items-stretch">
            <SikaCard className="space-y-3">
              <p className="text-xs font-bold uppercase tracking-wider" style={{ color: '#23305C' }}>
                Built for Trust
              </p>
              <h2 className="text-2xl font-bold">Double-entry ledger &amp; zero card storage</h2>
              <ul className="text-sm space-y-1.5 opacity-85">
                <li>• Money stored strictly as integer pesewas (BIGINT)</li>
                <li>• Every write API enforces Idempotency-Key</li>
                <li>• Ghana Card &amp; account numbers encrypted with AES-256-GCM</li>
                <li>• Daily pool balance checks &amp; immutable audit logs</li>
              </ul>
            </SikaCard>

            <SikaCard className="space-y-3">
              <p className="text-xs font-bold uppercase tracking-wider" style={{ color: '#9E3822' }}>
                Transparent Pricing
              </p>
              <h2 className="text-2xl font-bold">Mobile Money &amp; Cards</h2>
              <p className="text-3xl font-extrabold" style={{ color: '#0F3D2E' }}>
                [YOUR RATE] <span className="text-sm font-normal opacity-80">per successful collection</span>
              </p>
              <ul className="text-sm space-y-1.5 opacity-85">
                <li>• Integer pesewa rounding (round half up)</li>
                <li>• Free instant test mode sandbox</li>
              </ul>
            </SikaCard>
          </section>

          {/* Akwaaba CTA */}
          <section aria-label="Get started" className="rounded-2xl p-8 sm:p-10 flex flex-wrap items-center justify-between gap-6" style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}>
            <div className="space-y-2 max-w-xl">
              <h2 className="text-2xl sm:text-3xl font-bold">Akwaaba. Ready to start collecting?</h2>
              <p className="text-sm opacity-90">
                Create your merchant account in 4 steps and get instant sandbox API keys.
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <Link
                href="/signup"
                className="min-h-[44px] px-6 py-3 rounded-xl font-semibold text-sm inline-flex items-center"
                style={{ backgroundColor: '#E2A72E', color: '#14201B' }}
              >
                Create Merchant Account
              </Link>
              <Link
                href="/developers"
                className="min-h-[44px] px-6 py-3 rounded-xl font-semibold text-sm inline-flex items-center border"
                style={{ borderColor: '#F3EBDD', color: '#F3EBDD' }}
              >
                Developer Portal
              </Link>
            </div>
          </section>
        </div>
      </main>

      <footer className="border-t py-6 px-4 sm:px-6 text-xs" style={{ borderColor: '#DDD2BE' }}>
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <span>© 2026 Sika Payments Ghana. Medaase for building with us.</span>
          <div className="flex flex-wrap gap-4">
            <Link href="/developers" className="underline min-h-[44px] flex items-center">
              API &amp; Sandbox
            </Link>
            <Link href="/contact" className="underline min-h-[44px] flex items-center">
              Contact
            </Link>
            <Link href="/terms" className="underline min-h-[44px] flex items-center">
              Terms
            </Link>
            <Link href="/privacy" className="underline min-h-[44px] flex items-center">
              Privacy
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
