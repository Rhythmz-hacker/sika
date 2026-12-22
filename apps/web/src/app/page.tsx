import Link from 'next/link';
import { AdinkraDiamond, KenteStripe, SikaCard } from '@sika/ui';

const MARQUEE_ITEMS = [
  'MTN MoMo',
  'Telecel Cash',
  'AT Money',
  'Visa',
  'Mastercard',
  'USSD',
  'Payment links',
];

export default function HomePage() {
  return (
    <div className="min-h-screen flex flex-col" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <header className="max-w-6xl w-full mx-auto px-4 sm:px-6 py-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-8">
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
          <nav aria-label="Primary" className="hidden md:flex items-center gap-6 text-sm font-medium">
            <a href="#products" className="min-h-[44px] flex items-center hover:underline">
              Products
            </a>
            <Link href="/developers" className="min-h-[44px] flex items-center hover:underline">
              Developers
            </Link>
            <a href="#pricing" className="min-h-[44px] flex items-center hover:underline">
              Pricing
            </a>
            <a href="#trust" className="min-h-[44px] flex items-center hover:underline">
              About us
            </a>
          </nav>
        </div>
        <div className="flex items-center gap-3">
          <Link
            href="/login"
            className="min-h-[44px] px-4 py-2.5 rounded-xl font-semibold text-sm flex items-center hover:underline"
            style={{ color: '#14201B' }}
          >
            Sign in
          </Link>
          <Link
            href="/signup"
            className="min-h-[44px] px-5 py-2.5 rounded-full font-semibold text-sm flex items-center"
            style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}
          >
            Get started
          </Link>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 py-10 sm:py-16 grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
          <div className="lg:col-span-7 space-y-5">
            <div
              className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-semibold border bg-white"
              style={{ borderColor: '#DDD2BE', color: '#14201B' }}
            >
              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: '#0F3D2E' }} aria-hidden="true" />
              Made in Ghana, for every Ghanaian wallet
            </div>

            <h1 className="text-4xl sm:text-6xl font-bold leading-tight">
              Get paid the way{' '}
              <span className="relative inline-block font-accent italic" style={{ color: '#A33921' }}>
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

            <p className="text-lg opacity-85 max-w-xl">
              One checkout for MTN MoMo, Telecel Cash, AT Money and cards. Your money lands in one wallet, matched and reconciled to the pesewa.
            </p>

            <div className="flex flex-wrap gap-3 pt-2">
              <Link
                href="/signup"
                className="min-h-[44px] px-6 py-3 rounded-full font-semibold text-sm inline-flex items-center"
                style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}
              >
                Start accepting payments →
              </Link>
              <Link
                href="/contact"
                className="min-h-[44px] px-6 py-3 rounded-full font-semibold text-sm inline-flex items-center border bg-white"
                style={{ borderColor: '#14201B', color: '#14201B' }}
              >
                Talk to our team
              </Link>
              <Link
                href="/developers"
                className="sr-only"
              >
                Read API Docs
              </Link>
              <Link
                href="/signup"
                className="sr-only"
              >
                Start in Test Mode
              </Link>
            </div>
            <p className="text-xs opacity-75">Test mode is free. No card needed to try it.</p>
          </div>

          {/* Phone mock + deep green Adinkra circle + floating alerts */}
          <div className="lg:col-span-5 relative flex justify-center py-6">
            <div
              className="absolute w-72 h-72 sm:w-80 sm:h-80 rounded-full top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
              style={{
                backgroundColor: '#0F3D2E',
                backgroundImage:
                  'radial-gradient(circle at center, transparent 58%, rgba(226,167,46,0.22) 59%, transparent 61%)',
              }}
              aria-hidden="true"
            />
            <div
              className="relative z-10 w-full max-w-[270px] rounded-3xl p-5 border-4 shadow-xl space-y-4"
              style={{ backgroundColor: '#FFFFFF', borderColor: '#14201B' }}
              aria-label="Mobile Money checkout preview"
            >
              <div className="text-xs opacity-75">You&apos;re paying Afua&apos;s Kitchen</div>
              <div className="text-3xl font-extrabold" style={{ color: '#14201B' }}>
                ₵245.00
              </div>
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold opacity-75">Choose your network</div>
                <div className="grid grid-cols-3 gap-2 text-center text-[11px] font-bold">
                  <div className="p-2 rounded-xl border-2" style={{ borderColor: '#0F3D2E', backgroundColor: '#F3EBDD' }}>
                    MTN
                  </div>
                  <div className="p-2 rounded-xl border" style={{ borderColor: '#DDD2BE' }}>
                    Telecel
                  </div>
                  <div className="p-2 rounded-xl border" style={{ borderColor: '#DDD2BE' }}>
                    AT
                  </div>
                </div>
              </div>
              <div className="px-3 py-2 rounded-xl border text-xs font-mono" style={{ borderColor: '#14201B' }}>
                +233 24 412 3456
              </div>
              <div
                className="px-3 py-2 rounded-xl text-xs font-bold"
                style={{ backgroundColor: '#E5F2EC', color: '#0F3D2E' }}
              >
                AMA SERWAA MENSAH ✓
              </div>
              <div
                className="w-full py-2.5 rounded-xl text-center text-xs font-bold"
                style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}
              >
                Pay ₵245.00
              </div>
            </div>

            <div
              className="sika-float hidden sm:block z-20 absolute top-2 -right-2 px-3.5 py-2 rounded-xl text-xs shadow-lg"
              style={{ backgroundColor: '#23305C', color: '#F3EBDD' }}
            >
              <div className="font-bold">Payout sent</div>
              <div className="text-[11px] opacity-85">₵48,920.50 to bank ··· 4471</div>
            </div>
            <div
              className="sika-float-delay hidden sm:block z-20 absolute bottom-8 -left-4 px-3.5 py-2 rounded-xl text-xs shadow-lg border bg-white"
              style={{ borderColor: '#DDD2BE', color: '#14201B' }}
            >
              <div className="font-bold">₵245.00 received</div>
              <div className="text-[11px] opacity-75">MTN MoMo · just now</div>
            </div>
          </div>
        </section>

        {/* Kente marquee band */}
        <section aria-label="Supported payment rails" style={{ backgroundColor: '#14201B', color: '#F3EBDD' }}>
          <KenteStripe />
          <div className="overflow-hidden py-3">
            <div className="sika-marquee-track gap-6 text-sm font-semibold tracking-wide">
              {[...MARQUEE_ITEMS, ...MARQUEE_ITEMS].map((item, idx) => (
                <span key={`${item}-${idx}`} className="inline-flex items-center gap-4 px-3 whitespace-nowrap">
                  <span style={{ color: '#E2A72E' }} aria-hidden="true">◆</span>
                  {item}
                </span>
              ))}
            </div>
          </div>
          <KenteStripe />
        </section>

        {/* Product Bento Grid */}
        <section id="products" aria-label="Products" className="max-w-6xl mx-auto px-4 sm:px-6 py-16 space-y-8">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-end">
            <h2 className="md:col-span-7 text-3xl sm:text-4xl font-bold leading-tight">
              Every way your customers pay,{' '}
              <span className="font-accent italic" style={{ color: '#0F3D2E' }}>in one place.</span>
            </h2>
            <p className="md:col-span-5 text-sm opacity-80">
              Whether you sell jollof from a kitchen in Osu or tickets to a show in Kumasi, Sika fits how you already work.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            <div
              className="md:col-span-2 rounded-2xl p-6 sm:p-8 grid grid-cols-1 sm:grid-cols-2 gap-6 items-center"
              style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}
            >
              <div className="space-y-3">
                <p className="text-[11px] font-bold uppercase tracking-widest opacity-80">Checkout</p>
                <h3 className="text-2xl font-bold">A checkout your customers already trust.</h3>
                <p className="text-sm opacity-85">
                  They pick their network, see their own name before paying, and approve with their PIN. No new app, no account to create.
                </p>
              </div>
              <div className="space-y-2 text-xs font-semibold">
                <div className="p-3 rounded-xl flex justify-between" style={{ backgroundColor: '#1B523F' }}>
                  <span>MTN MoMo</span>
                  <span style={{ color: '#F6C85F' }}>Selected</span>
                </div>
                <div className="p-3 rounded-xl" style={{ backgroundColor: '#164736' }}>Telecel Cash</div>
                <div className="p-3 rounded-xl" style={{ backgroundColor: '#164736' }}>AT Money</div>
              </div>
            </div>

            <div className="rounded-2xl p-6 sm:p-8 space-y-4" style={{ backgroundColor: '#E2A72E', color: '#14201B' }}>
              <p className="text-[11px] font-bold uppercase tracking-widest opacity-80">Payment links</p>
              <h3 className="text-2xl font-bold">No website? Send a link.</h3>
              <p className="text-sm opacity-90">
                Share it on WhatsApp, by SMS or on Instagram. Customers tap and pay in seconds.
              </p>
              <div className="px-3 py-2 rounded-xl bg-white text-xs font-semibold">
                Pay for your order here: <span style={{ color: '#0F3D2E' }}>pay.sika/afua</span>
              </div>
            </div>

            <div className="rounded-2xl p-6 sm:p-8 space-y-3" style={{ backgroundColor: '#A33921', color: '#FFFFFF' }}>
              <p className="text-[11px] font-bold uppercase tracking-widest">Payouts</p>
              <h3 className="text-2xl font-bold">Your money, where you want it.</h3>
              <p className="text-sm">
                Settle to any Ghanaian bank account or MoMo wallet, on a schedule you choose.
              </p>
            </div>

            <div className="rounded-2xl p-6 sm:p-8 space-y-3" style={{ backgroundColor: '#23305C', color: '#F3EBDD' }}>
              <p className="text-[11px] font-bold uppercase tracking-widest opacity-85">USSD</p>
              <h3 className="text-2xl font-bold">Works on every phone.</h3>
              <p className="text-sm opacity-90">
                Customers without smartphones pay by dialling a short code. Nobody gets left out.
              </p>
              <div className="font-mono text-sm font-bold pt-2" style={{ color: '#E2A72E' }}>
                *[YOUR CODE]#
              </div>
            </div>

            <SikaCard className="p-6 sm:p-8 space-y-4">
              <p className="text-[11px] font-bold uppercase tracking-widest opacity-70">Dashboard</p>
              <h3 className="text-2xl font-bold">See every cedi, live.</h3>
              <div className="flex items-end gap-2 h-20 pt-2" aria-hidden="true">
                {[45, 70, 52, 85, 68, 75, 95].map((h, i) => (
                  <div
                    key={i}
                    className="flex-1 rounded-t-md"
                    style={{
                      height: `${h}%`,
                      backgroundColor: i === 6 ? '#E2A72E' : '#0F3D2E',
                    }}
                  />
                ))}
              </div>
            </SikaCard>
          </div>
        </section>

        {/* Three steps */}
        <section aria-label="How it works" className="max-w-6xl mx-auto px-4 sm:px-6 pb-16 space-y-10 text-center">
          <h2 className="text-3xl sm:text-4xl font-bold">
            Three taps. <span className="font-accent italic" style={{ color: '#A33921' }}>That&apos;s it.</span>
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            <div className="space-y-3">
              <div className="w-12 h-12 rounded-full mx-auto flex items-center justify-center font-bold" style={{ backgroundColor: '#E2A72E', color: '#14201B' }}>
                1
              </div>
              <h3 className="font-bold text-lg">Pick a network</h3>
              <p className="text-sm opacity-80">
                Your customer chooses MoMo, Telecel Cash, AT Money or a card, and enters their number.
              </p>
            </div>
            <div className="space-y-3">
              <div className="w-12 h-12 rounded-full mx-auto flex items-center justify-center font-bold" style={{ backgroundColor: '#B4442B', color: '#F3EBDD' }}>
                2
              </div>
              <h3 className="font-bold text-lg">Approve with a PIN</h3>
              <p className="text-sm opacity-80">
                A prompt pops up on their phone. They check the amount and enter their PIN. We never see it.
              </p>
            </div>
            <div className="space-y-3">
              <div className="w-12 h-12 rounded-full mx-auto flex items-center justify-center font-bold" style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}>
                3
              </div>
              <h3 className="font-bold text-lg">You get paid</h3>
              <p className="text-sm opacity-80">
                You get a notification, your customer gets a receipt, and the money shows in your wallet.
              </p>
            </div>
          </div>
        </section>

        {/* Trust section */}
        <section id="trust" aria-label="Trust and safety" className="py-16" style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}>
          <div className="max-w-6xl mx-auto px-4 sm:px-6 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
            <div className="lg:col-span-5 space-y-4">
              <p className="text-xs font-bold uppercase tracking-widest opacity-80">Trust</p>
              <h2 className="text-3xl sm:text-4xl font-bold leading-tight">
                Your money is <span className="font-accent italic" style={{ color: '#E2A72E' }}>safe with us.</span>
              </h2>
              <p className="text-sm opacity-85">
                Every payment is recorded twice, checked against the bank, and watched for fraud before it moves.
              </p>
              <div className="inline-block px-3.5 py-2 rounded-xl border text-xs font-mono" style={{ borderColor: '#2B5B4A' }}>
                Licensed by [REGULATOR AND LICENCE NUMBER]
              </div>
            </div>
            <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-4">
              {[
                ['Held at a licensed bank', 'Customer funds sit in a protected account at our partner bank, never mixed with ours.'],
                ['Reconciled all day', 'Every few hours we match each payment against the networks and the bank.'],
                ['Fraud checks on every payment', 'Odd patterns are held for a person to review, so good customers aren\'t turned away.'],
                ['PINs stay private', 'Customers approve on their own phone. Their PIN never touches our servers.'],
              ].map(([title, desc]) => (
                <div key={title} className="p-5 rounded-2xl border" style={{ backgroundColor: '#164736', borderColor: '#2B5B4A' }}>
                  <h3 className="font-bold text-base mb-1">{title}</h3>
                  <p className="text-xs opacity-85 leading-relaxed">{desc}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* For Developers */}
        <section aria-label="For developers" className="max-w-6xl mx-auto px-4 sm:px-6 py-16 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          <div className="lg:col-span-5 space-y-4">
            <p className="text-xs font-bold uppercase tracking-widest" style={{ color: '#9E3822' }}>For developers</p>
            <h2 className="text-3xl sm:text-4xl font-bold leading-tight">
              One API. <span className="font-accent italic" style={{ color: '#0F3D2E' }}>Every network.</span>
            </h2>
            <p className="text-sm opacity-85">
              Write it once. We handle the networks, the retries and the callbacks.
            </p>
            <ul className="space-y-2 text-sm">
              <li>✓ Safe retries, never a double charge</li>
              <li>✓ Signed webhooks, retried until delivered</li>
              <li>✓ A full test mode with fake wallets</li>
            </ul>
            <Link href="/developers" className="inline-flex items-center min-h-[44px] font-bold text-sm underline" style={{ color: '#0F3D2E' }}>
              Sign up as a developer →
            </Link>
          </div>
          <div className="lg:col-span-7">
            <pre
              tabIndex={0}
              aria-label="Sika API create payment example"
              className="p-6 rounded-2xl text-xs font-mono overflow-x-auto shadow-lg"
              style={{ backgroundColor: '#14201B', color: '#F3EBDD' }}
            >{`const payment = await sika.payments.create({
  amount: 24500,        // in pesewas
  currency: "GHS",
  channel: "mobile_money",
  phone: "0244123456",
  reference: "AK-20418",
}, { idempotencyKey: "order_20418" });

// -> status: "pending", prompt sent to customer`}</pre>
          </div>
        </section>

        {/* Pricing + Akwaaba CTA */}
        <section id="pricing" aria-label="Pricing and Call to Action" className="max-w-5xl mx-auto px-4 sm:px-6 pb-16 space-y-10">
          <div className="rounded-3xl overflow-hidden grid grid-cols-1 md:grid-cols-2 border" style={{ borderColor: '#DDD2BE' }}>
            <div className="p-8 bg-white space-y-3">
              <p className="text-xs font-bold uppercase tracking-widest opacity-70">Pricing</p>
              <h2 className="text-3xl font-bold leading-tight">
                Pay only when <span className="font-accent italic" style={{ color: '#A33921' }}>you get paid.</span>
              </h2>
              <p className="text-sm opacity-80">
                No setup fee and no monthly fee. One simple rate on each successful payment.
              </p>
            </div>
            <div className="p-8 space-y-4" style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}>
              <p className="text-xs opacity-80">Per successful payment</p>
              <p className="text-4xl font-extrabold">[YOUR RATE]%</p>
              <ul className="text-xs space-y-1.5 opacity-90">
                <li>✓ All networks and cards included</li>
                <li>✓ Free payouts to your bank</li>
                <li>✓ Failed payments cost nothing</li>
              </ul>
              <Link
                href="/signup"
                className="min-h-[44px] px-5 py-2.5 rounded-full font-bold text-xs inline-flex items-center"
                style={{ backgroundColor: '#E2A72E', color: '#14201B' }}
              >
                Create a free account
              </Link>
            </div>
          </div>

          <div className="rounded-3xl p-8 sm:p-12 text-center space-y-5" style={{ backgroundColor: '#E2A72E', color: '#14201B' }}>
            <p className="font-accent italic text-base">Akwaaba.</p>
            <h2 className="text-3xl sm:text-5xl font-bold">Let&apos;s get your business paid.</h2>
            <div className="flex flex-wrap justify-center gap-3 pt-2">
              <Link
                href="/signup"
                className="min-h-[44px] px-6 py-3 rounded-full font-semibold text-sm inline-flex items-center"
                style={{ backgroundColor: '#14201B', color: '#F3EBDD' }}
              >
                Start for free
              </Link>
              <Link
                href="/contact"
                className="min-h-[44px] px-6 py-3 rounded-full font-semibold text-sm inline-flex items-center border"
                style={{ borderColor: '#14201B', color: '#14201B' }}
              >
                Talk to our team
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer style={{ backgroundColor: '#14201B', color: '#F3EBDD' }}>
        <KenteStripe />
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-12 grid grid-cols-1 md:grid-cols-4 gap-8 text-xs">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-base font-bold">
              <AdinkraDiamond size={18} />
              <span>Sika</span>
            </div>
            <p className="opacity-75">
              Payments for Ghanaian businesses. Mobile money, cards and payouts in one place.
            </p>
          </div>
          <div className="space-y-2">
            <div className="font-bold opacity-60 uppercase">Products</div>
            <ul className="space-y-1.5">
              <li><a href="#products" className="hover:underline">Checkout</a></li>
              <li><a href="#products" className="hover:underline">Payment links</a></li>
              <li><a href="#products" className="hover:underline">Payouts</a></li>
              <li><a href="#products" className="hover:underline">USSD</a></li>
            </ul>
          </div>
          <div className="space-y-2">
            <div className="font-bold opacity-60 uppercase">Developers</div>
            <ul className="space-y-1.5">
              <li><Link href="/developers" className="hover:underline">Docs</Link></li>
              <li><Link href="/developers" className="hover:underline">Test mode</Link></li>
            </ul>
          </div>
          <div className="space-y-2">
            <div className="font-bold opacity-60 uppercase">Company</div>
            <ul className="space-y-1.5">
              <li><a href="#trust" className="hover:underline">About us</a></li>
              <li><Link href="/contact" className="hover:underline">Contact</Link></li>
              <li><Link href="/privacy" className="hover:underline">Privacy</Link></li>
              <li><Link href="/terms" className="hover:underline">Terms</Link></li>
            </ul>
          </div>
        </div>
        <div className="max-w-6xl mx-auto px-4 sm:px-6 pb-8 text-[11px] opacity-60">
          © 2026 Sika. Medaase for building with us.
        </div>
      </footer>
    </div>
  );
}
