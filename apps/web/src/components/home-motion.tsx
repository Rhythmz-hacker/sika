'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { formatMinor } from '@sika/shared/money';
import { AdinkraDiamond, KenteStripe, SikaCard } from '@sika/ui';
import { computeCalculatorPesewas, SIKA_PRICING_CONFIG } from '@/lib/pricing-config';

const MARQUEE_ITEMS = [
  { name: 'MTN MoMo', color: '#E2A72E' },
  { name: 'Telecel Cash', color: '#B4442B' },
  { name: 'AT Money', color: '#23305C' },
  { name: 'Visa', color: '#23305C' },
  { name: 'Mastercard', color: '#B4442B' },
  { name: 'USSD', color: '#0F3D2E' },
  { name: 'Payment Links', color: '#E2A72E' },
];

const HERO_STEPS = [
  { label: 'Pick network', network: 'MTN MoMo', phone: '024 ···· ····', prompt: false, pins: 0, paid: false, balanceMinor: 120000 },
  { label: 'Enter number', network: 'MTN MoMo', phone: '024 412 3456', prompt: false, pins: 0, paid: false, balanceMinor: 120000 },
  { label: 'Approve prompt', network: 'MTN MoMo', phone: '024 412 3456', prompt: true, pins: 2, paid: false, balanceMinor: 120000 },
  { label: 'PIN entered', network: 'MTN MoMo', phone: '024 412 3456', prompt: true, pins: 4, paid: false, balanceMinor: 120000 },
  { label: 'Paid', network: 'MTN MoMo', phone: '024 412 3456', prompt: false, pins: 4, paid: true, balanceMinor: 144500 },
] as const;

const CODE_LINES = `POST /v1/payments
Idempotency-Key: order-245
{
  "amountMinor": 24500,
  "currency": "GHS",
  "rail": "mtn_momo",
  "payerPhone": "0244123456"
}`;

export function HomeMotionExperience() {
  const rootRef = useRef<HTMLDivElement>(null);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [heroStepIdx, setHeroStepIdx] = useState(HERO_STEPS.length - 1);
  const [amountMinor, setAmountMinor] = useState(24500);
  const [typedLen, setTypedLen] = useState(CODE_LINES.length);
  const [showJsonResp, setShowJsonResp] = useState(true);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onChange);

    if (mq.matches) {
      setHeroStepIdx(HERO_STEPS.length - 1);
      setTypedLen(CODE_LINES.length);
      setShowJsonResp(true);
      return () => mq.removeEventListener('change', onChange);
    }

    // Loop hero phone payment steps (start after initial paint for fast LCP)
    let stepTimer: ReturnType<typeof setInterval> | undefined;
    let codeTimer: ReturnType<typeof setInterval> | undefined;
    let ctx: { revert: () => void } | null = null;

    const startTimer = setTimeout(() => {
      setHeroStepIdx(0);
      stepTimer = setInterval(() => {
        setHeroStepIdx((prev) => (prev + 1) % HERO_STEPS.length);
      }, 950);

      setTypedLen(0);
      setShowJsonResp(false);
      codeTimer = setInterval(() => {
        setTypedLen((prev) => {
          if (prev >= CODE_LINES.length) {
            setShowJsonResp(true);
            return prev;
          }
          return prev + 8;
        });
      }, 70);

      void (async () => {
        const [{ gsap }, { ScrollTrigger }] = await Promise.all([
          import('gsap'),
          import('gsap/ScrollTrigger'),
        ]);
        gsap.registerPlugin(ScrollTrigger);
        if (!rootRef.current) return;

        ctx = gsap.context(() => {
          gsap.from('.sika-kente-weave', {
            scaleX: 0,
            transformOrigin: 'left center',
            duration: 0.7,
            ease: 'power2.out',
          });

          gsap.to('.sika-adinkra-drift', {
            y: -14,
            rotation: 8,
            duration: 4,
            repeat: -1,
            yoyo: true,
            ease: 'sine.inOut',
          });

          gsap.to('.sika-coin-travel', {
            x: 240,
            duration: 2.2,
            repeat: -1,
            ease: 'power1.inOut',
            scrollTrigger: {
              trigger: '[data-testid="how-money-moves"]',
              start: 'top 80%',
            },
          });

          gsap.from('.sika-dash-line', {
            strokeDashoffset: 320,
            duration: 1.2,
            ease: 'power2.out',
            scrollTrigger: {
              trigger: '[data-testid="dashboard-preview"]',
              start: 'top 80%',
            },
          });

          const mm = gsap.matchMedia();
          mm.add('(min-width: 768px)', () => {
            gsap.from('.sika-tap-card', {
              y: 28,
              opacity: 0,
              stagger: 0.2,
              duration: 0.6,
              scrollTrigger: {
                trigger: '[data-testid="three-taps"]',
                start: 'top 25%',
                end: '+=240',
                pin: true,
                scrub: 0.5,
              },
            });
          });
          mm.add('(max-width: 767px)', () => {
            gsap.from('.sika-tap-card', {
              y: 16,
              opacity: 0,
              stagger: 0.15,
              duration: 0.5,
              scrollTrigger: {
                trigger: '[data-testid="three-taps"]',
                start: 'top 85%',
              },
            });
          });
        }, rootRef);
      })();
    }, 600);

    return () => {
      mq.removeEventListener('change', onChange);
      clearTimeout(startTimer);
      if (stepTimer) clearInterval(stepTimer);
      if (codeTimer) clearInterval(codeTimer);
      ctx?.revert();
    };
  }, []);

  const heroStep = HERO_STEPS[heroStepIdx] ?? HERO_STEPS[HERO_STEPS.length - 1]!;
  const calc = computeCalculatorPesewas(amountMinor);

  return (
    <div ref={rootRef} className="min-h-screen flex flex-col relative overflow-x-hidden" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <div className="sika-kente-weave">
        <KenteStripe />
      </div>

      {/* Subtle drifting Adinkra accents */}
      <div aria-hidden="true" className="pointer-events-none fixed top-24 right-8 opacity-10 sika-adinkra-drift hidden lg:block">
        <AdinkraDiamond size={72} />
      </div>

      <header className="max-w-6xl w-full mx-auto px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-8">
          <Link
            href="/"
            className="flex items-center gap-2.5 text-2xl font-bold tracking-tight min-h-[44px]"
            style={{ color: '#0F3D2E' }}
          >
            <AdinkraDiamond size={24} />
            <span>Sika</span>
          </Link>
          <nav aria-label="Primary" className="hidden md:flex items-center gap-6 text-sm font-medium">
            <a href="#products" className="min-h-[44px] flex items-center hover:underline">Products</a>
            <Link href="/developers" className="min-h-[44px] flex items-center hover:underline">Developers</Link>
            <a href="#pricing" className="min-h-[44px] flex items-center hover:underline">Pricing</a>
            <a href="#trust" className="min-h-[44px] flex items-center hover:underline">Trust</a>
          </nav>
        </div>
        <div className="flex items-center gap-3">
          <Link href="/login" className="min-h-[44px] px-4 rounded-xl font-semibold text-sm flex items-center hover:underline">
            Sign in
          </Link>
          <Link
            href="/signup"
            className="min-h-[44px] px-5 rounded-full font-semibold text-sm flex items-center"
            style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}
          >
            Get started
          </Link>
        </div>
      </header>

      <main className="flex-1">
        {/* 1. Hero */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 py-10 sm:py-16 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          <div className="lg:col-span-6 space-y-5">
            <h1 className="text-4xl sm:text-6xl font-bold leading-tight">
              Get paid the way{' '}
              <span className="font-accent italic" style={{ color: '#B4442B' }}>
                Ghana pays.
              </span>
            </h1>
            <p className="text-base sm:text-lg opacity-80">
              Mobile Money first, cards second, settled to your bank.
            </p>
            <div className="flex flex-wrap gap-3 pt-1">
              <Link
                href="/signup"
                className="min-h-[44px] px-6 rounded-full font-semibold text-sm flex items-center"
                style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}
              >
                Start free in test mode
              </Link>
              <Link
                href="/developers/signup"
                className="min-h-[44px] px-6 rounded-full font-semibold text-sm border flex items-center"
                style={{ borderColor: '#0F3D2E', color: '#0F3D2E' }}
              >
                Developer sandbox
              </Link>
            </div>
          </div>

          {/* Animated Hero Phone Mock */}
          <div className="lg:col-span-6 flex justify-center">
            <div
              data-testid="hero-phone-loop"
              className="w-full max-w-xs rounded-3xl border-4 p-5 shadow-lg space-y-4 bg-[#FBF7F0]"
              style={{ borderColor: '#14201B' }}
            >
              <div className="flex items-center justify-between text-xs font-bold">
                <span className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: '#E2A72E' }} />
                  {heroStep.network}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-black/5" data-testid="hero-step-label">
                  {heroStep.label}
                </span>
              </div>

              <div className="p-3 rounded-2xl border bg-white text-center space-y-1" style={{ borderColor: '#E5DAC6' }}>
                <p className="text-xs opacity-65">Afua&apos;s Kitchen</p>
                <p className="text-2xl font-bold" style={{ color: '#0F3D2E' }}>₵245.00</p>
                <p className="text-xs font-mono opacity-80">{heroStep.phone}</p>
              </div>

              {heroStep.prompt && (
                <div className="p-3 rounded-2xl text-xs text-center space-y-2" style={{ backgroundColor: '#23305C', color: '#F3EBDD' }}>
                  <p className="font-semibold">Approve ₵245.00 on your phone</p>
                  <div className="flex justify-center gap-2">
                    {[0, 1, 2, 3].map((dot) => (
                      <span
                        key={dot}
                        className="w-3 h-3 rounded-full border border-white/60"
                        style={{ backgroundColor: dot < heroStep.pins ? '#E2A72E' : 'transparent' }}
                      />
                    ))}
                  </div>
                </div>
              )}

              {heroStep.paid && (
                <div
                  data-testid="hero-paid-badge"
                  className="p-3 rounded-2xl text-center text-sm font-bold"
                  style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}
                >
                  ✓ Paid · {formatMinor(heroStep.balanceMinor)} balance
                </div>
              )}
            </div>
          </div>
        </section>

        {/* 2. Kente Marquee */}
        <div
          className="border-y py-3 overflow-hidden"
          style={{ borderColor: '#DDD2BE', backgroundColor: '#0F3D2E', color: '#F3EBDD' }}
        >
          <div className="max-w-6xl mx-auto px-4 flex flex-wrap items-center justify-center gap-6 text-xs font-bold tracking-wide uppercase">
            {MARQUEE_ITEMS.map((item) => (
              <span key={item.name} className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: item.color }} aria-hidden="true" />
                {item.name}
              </span>
            ))}
          </div>
        </div>

        {/* 3. How money moves */}
        <section data-testid="how-money-moves" className="max-w-6xl mx-auto px-4 sm:px-6 py-12 space-y-6">
          <div className="text-center space-y-1">
            <h2 className="text-2xl sm:text-3xl font-bold">How money moves</h2>
            <p className="text-sm opacity-75">From your customer&apos;s MoMo wallet straight to your shop.</p>
          </div>
          <SikaCard>
            <div className="flex flex-col md:flex-row items-center justify-between gap-6 py-4">
              <div className="text-center space-y-1">
                <div className="w-14 h-14 mx-auto rounded-2xl flex items-center justify-center font-bold text-white" style={{ backgroundColor: '#23305C' }}>
                  Phone
                </div>
                <p className="text-xs font-semibold">Customer MoMo</p>
              </div>
              <div className="relative flex-1 h-10 flex items-center justify-center overflow-hidden min-w-[180px]">
                <div className="w-full h-1 rounded-full" style={{ backgroundColor: '#DDD2BE' }} />
                <span
                  className={`absolute left-4 w-8 h-8 rounded-full flex items-center justify-center font-bold text-sm shadow ${reducedMotion ? '' : 'sika-coin-travel'}`}
                  style={{ backgroundColor: '#E2A72E', color: '#14201B' }}
                >
                  ₵
                </span>
              </div>
              <div className="text-center space-y-1">
                <div className="w-14 h-14 mx-auto rounded-2xl flex items-center justify-center" style={{ backgroundColor: '#0F3D2E' }}>
                  <AdinkraDiamond size={26} />
                </div>
                <p className="text-xs font-semibold">Sika Ledger</p>
              </div>
              <div className="relative flex-1 h-10 flex items-center justify-center overflow-hidden min-w-[180px]">
                <div className="w-full h-1 rounded-full" style={{ backgroundColor: '#DDD2BE' }} />
                <span
                  className={`absolute left-4 w-8 h-8 rounded-full flex items-center justify-center font-bold text-sm shadow ${reducedMotion ? '' : 'sika-coin-travel'}`}
                  style={{ backgroundColor: '#E2A72E', color: '#14201B' }}
                >
                  ₵
                </span>
              </div>
              <div className="text-center space-y-1">
                {/* Original Ghanaian market stall SVG */}
                <svg aria-hidden="true" viewBox="0 0 64 64" className="w-14 h-14 mx-auto">
                  <polygon points="8,24 56,24 60,12 4,12" fill="#B4442B" />
                  <rect x="12" y="24" width="40" height="28" rx="4" fill="#0F3D2E" />
                  <rect x="24" y="34" width="16" height="18" fill="#E2A72E" />
                </svg>
                <p className="text-xs font-semibold">Merchant Shop</p>
              </div>
            </div>
          </SikaCard>
        </section>

        {/* 4. Products (4 animated cards, 3-5 word labels) */}
        <section id="products" className="max-w-6xl mx-auto px-4 sm:px-6 py-10 space-y-6">
          <div className="text-center space-y-1">
            <h2 className="text-2xl sm:text-3xl font-bold">Built for every Ghanaian sale</h2>
            <p className="text-sm opacity-75">One platform for shops, apps, and marketplaces.</p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              { title: 'Phone MoMo checkout', color: '#E2A72E', icon: 'M12 18h.01M8 4h8a2 2 0 012 2v12a2 2 0 01-2 2H8a2 2 0 01-2-2V6a2 2 0 012-2z' },
              { title: 'Shareable payment links', color: '#0F3D2E', icon: 'M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101' },
              { title: 'Direct bank payouts', color: '#23305C', icon: 'M3 10h18M5 10v8m4-8v8m6-8v8m4-8v8M2 18h20M12 3l9 7H3l9-7z' },
              { title: 'Offline USSD keypad', color: '#B4442B', icon: 'M7 7h2v2H7V7zm4 0h2v2h-2V7zm4 0h2v2h-2V7zm-8 4h2v2H7v-2zm4 0h2v2h-2v-2zm4 0h2v2h-2v-2z' },
            ].map((p) => (
              <SikaCard key={p.title}>
                <div className="space-y-3">
                  <div className="w-11 h-11 rounded-2xl flex items-center justify-center" style={{ backgroundColor: p.color }}>
                    <svg aria-hidden="true" viewBox="0 0 24 24" className="w-6 h-6 text-white" fill="none" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d={p.icon} />
                    </svg>
                  </div>
                  <p className="font-bold text-sm">{p.title}</p>
                </div>
              </SikaCard>
            ))}
          </div>
        </section>

        {/* 5. Three taps */}
        <section data-testid="three-taps" className="max-w-6xl mx-auto px-4 sm:px-6 py-10 space-y-6">
          <div className="text-center space-y-1">
            <h2 className="text-2xl sm:text-3xl font-bold">Paid in three taps</h2>
            <p className="text-sm opacity-75">No card number typing required.</p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {[
              { step: '1', title: 'Customer picks network', caption: 'MTN, Telecel, or AT' },
              { step: '2', title: 'Confirms name and PIN', caption: 'Account holder shown first' },
              { step: '3', title: 'Money settles cleanly', caption: 'Balanced double-entry ledger' },
            ].map((s) => (
              <SikaCard key={s.step} className="sika-tap-card">
                <span className="inline-flex w-8 h-8 rounded-full items-center justify-center text-xs font-bold mb-2" style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}>
                  {s.step}
                </span>
                <h3 className="font-bold text-base">{s.title}</h3>
                <p className="text-xs opacity-75 mt-1">{s.caption}</p>
              </SikaCard>
            ))}
          </div>
        </section>

        {/* 6. Dashboard preview + Developer code typing */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 py-10 grid grid-cols-1 lg:grid-cols-2 gap-6">
          <SikaCard>
            <div data-testid="dashboard-preview" className="space-y-3">
              <h2 className="text-xl font-bold">Clear Ghana-time dashboard</h2>
              <p className="text-xs opacity-75">Live sandbox preview in pesewas.</p>
              <svg aria-hidden="true" viewBox="0 0 320 90" className="w-full h-24">
                <path
                  className="sika-dash-line"
                  d="M10 75 L70 55 L130 62 L190 30 L250 38 L310 12"
                  fill="none"
                  stroke="#0F3D2E"
                  strokeWidth="4"
                  strokeDasharray="320"
                  strokeDashoffset="0"
                />
              </svg>
            </div>
          </SikaCard>

          <SikaCard>
            <div data-testid="dev-code-preview" className="space-y-3">
              <h2 className="text-xl font-bold">One clean API for Ghana</h2>
              <p className="text-xs opacity-75">Idempotent writes and signed webhooks.</p>
              <pre className="p-3 rounded-xl text-xs font-mono overflow-x-auto" style={{ backgroundColor: '#14201B', color: '#F3EBDD' }}>
                {CODE_LINES.slice(0, typedLen)}
              </pre>
              {showJsonResp && (
                <pre className="p-2.5 rounded-xl text-xs font-mono" style={{ backgroundColor: '#0F3D2E', color: '#E2A72E' }}>
                  {`201 Created · { "status": "pending", "reference": "SK-TEST-001" }`}
                </pre>
              )}
            </div>
          </SikaCard>
        </section>

        {/* 7. Pricing & Fee Calculator (gated by SHOW_FEE_CALCULATOR=false by default) */}
        <section id="pricing" className="max-w-4xl mx-auto px-4 sm:px-6 py-10">
          <SikaCard>
            {SIKA_PRICING_CONFIG.showFeeCalculator ? (
              <div data-testid="fee-calculator" className="space-y-4">
                <div>
                  <h2 className="text-2xl font-bold">Simple, transparent pricing</h2>
                  <p className="text-xs opacity-75">Rate: {calc.rateLabel} · Zero hidden fees.</p>
                </div>
                <div>
                  <label htmlFor="calc-slider" className="block text-xs font-semibold mb-2">
                    Payment amount: <strong data-testid="calc-amount">{formatMinor(calc.amountMinor)}</strong>
                  </label>
                  <input
                    id="calc-slider"
                    type="range"
                    min={100}
                    max={500000}
                    step={100}
                    value={amountMinor}
                    onChange={(e) => setAmountMinor(Number(e.target.value))}
                    className="w-full min-h-[44px]"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                  <div className="p-3 rounded-xl border bg-white/70" style={{ borderColor: '#E5DAC6' }}>
                    <p className="text-xs opacity-70">Sika fee</p>
                    <p className="font-bold text-lg" data-testid="calc-fee">
                      {calc.feeMinor !== null ? formatMinor(calc.feeMinor) : calc.rateLabel}
                    </p>
                  </div>
                  <div className="p-3 rounded-xl border bg-white/70" style={{ borderColor: '#E5DAC6' }}>
                    <p className="text-xs opacity-70">You receive</p>
                    <p className="font-bold text-lg" data-testid="calc-receive">
                      {calc.receiveMinor !== null
                        ? formatMinor(calc.receiveMinor)
                        : `${formatMinor(calc.amountMinor)} − ${calc.rateLabel}`}
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <div className="text-center space-y-2 py-2">
                <h2 className="text-2xl font-bold">Simple, transparent pricing</h2>
                <p className="text-sm opacity-80">
                  Flat rate: <strong>{SIKA_PRICING_CONFIG.rateLabel}</strong> per successful payment · Zero monthly fees.
                </p>
              </div>
            )}
          </SikaCard>
        </section>

        {/* 8. Trust section */}
        <section id="trust" className="max-w-6xl mx-auto px-4 sm:px-6 py-10 space-y-6">
          <div className="text-center space-y-1">
            <h2 className="text-2xl sm:text-3xl font-bold">Built on ledger safety</h2>
            <p className="text-sm opacity-75">Every cedi is balanced in integer pesewas.</p>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              { title: 'Bank-grade ledger', caption: 'Double-entry, append-only' },
              { title: 'Verified signatures', caption: 'HMAC-SHA256 webhooks' },
              { title: 'Name lookup first', caption: 'Confirm before paying' },
              { title: 'Encrypted PII', caption: 'Ghana Cards & accounts' },
            ].map((t) => (
              <SikaCard key={t.title}>
                <p className="font-bold text-sm" style={{ color: '#0F3D2E' }}>{t.title}</p>
                <p className="text-xs opacity-75 mt-1">{t.caption}</p>
              </SikaCard>
            ))}
          </div>
        </section>
      </main>

      <footer className="border-t py-6 px-4 text-xs" style={{ borderColor: '#DDD2BE' }}>
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-4">
          <span>Akwaaba · Sika Ghana</span>
          <div className="flex gap-4">
            <Link href="/terms" className="underline">Terms (draft)</Link>
            <Link href="/privacy" className="underline">Privacy (draft)</Link>
            <Link href="/contact" className="underline">Contact</Link>
            <Link href="/partners/apply" className="underline">Partners</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
