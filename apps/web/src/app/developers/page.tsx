import type { Metadata } from 'next';
import Link from 'next/link';
import { SANDBOX_TEST_NUMBERS } from '@sika/providers';
import { AdinkraDiamond, KenteStripe, SikaCard } from '@sika/ui';
import openapiSpec from '@/lib/openapi.json';

export const metadata: Metadata = {
  title: 'Developer Portal & API Reference',
  description:
    'OpenAPI reference, sandbox test wallets generated from Sika provider constants, and HMAC-SHA256 webhook verification.',
};

type PathMethods = Record<
  string,
  {
    summary?: string;
    description?: string;
    parameters?: Array<{ name: string; in: string; required?: boolean }>;
    responses?: Record<string, { description?: string }>;
  }
>;

export default function DeveloperPortalPage() {
  const paths = Object.entries(openapiSpec.paths as Record<string, PathMethods>);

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
          <span>Sika Developers</span>
        </Link>
        <nav aria-label="Developer navigation" className="flex flex-wrap items-center gap-3">
          <Link
            href="/"
            className="min-h-[44px] px-4 py-2.5 rounded-xl font-semibold text-sm flex items-center"
            style={{ color: '#14201B' }}
          >
            Home
          </Link>
          <Link
            href="/signup"
            className="min-h-[44px] px-5 py-2.5 rounded-xl font-semibold text-sm flex items-center"
            style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}
          >
            Get Test API Keys
          </Link>
        </nav>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 space-y-10">
        <section className="max-w-3xl space-y-3">
          <p className="text-xs font-bold uppercase tracking-widest" style={{ color: '#9E3822' }}>
            Developer Portal · OpenAPI {openapiSpec.openapi}
          </p>
          <h1 className="text-3xl sm:text-5xl font-bold">
            Build Ghana payments in <span className="font-accent italic" style={{ color: '#0F3D2E' }}>pesewas</span>, never floats.
          </h1>
          <p className="text-base opacity-85">
            Every write endpoint requires an <code className="font-mono text-sm">Idempotency-Key</code>. Test mode keys (<code className="font-mono text-sm">sk_test_</code>) are completely isolated from live money.
          </p>
        </section>

        <section aria-label="Quickstart API example" className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <SikaCard className="space-y-3">
            <h2 className="text-lg font-bold" style={{ color: '#0F3D2E' }}>
              1. Create a Payment (MoMo First)
            </h2>
            <p className="text-sm opacity-80">
              Amounts are integer pesewas (<code className="font-mono">24500</code> = ₵245.00). Sika resolves the account holder name before initiating the prompt.
            </p>
            <pre
              tabIndex={0}
              aria-label="Create payment curl example"
              className="p-4 rounded-xl text-xs font-mono overflow-x-auto"
              style={{ backgroundColor: '#14201B', color: '#F3EBDD' }}
            >{`curl -X POST ${process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000'}/v1/payments \\
  -H "Authorization: Bearer sk_test_your_key" \\
  -H "Idempotency-Key: order-9481" \\
  -H "Content-Type: application/json" \\
  -d '{
    "amountMinor": 24500,
    "currency": "GHS",
    "rail": "mtn_momo",
    "payerPhone": "0244123456"
  }'`}</pre>
          </SikaCard>

          <SikaCard className="space-y-3">
            <h2 className="text-lg font-bold" style={{ color: '#23305C' }}>
              2. Verify Webhook Signatures
            </h2>
            <p className="text-sm opacity-80">
              Every webhook carries <code className="font-mono">Sika-Signature: t=...,v1=...</code> computed as HMAC-SHA256 over <code className="font-mono">t + &quot;.&quot; + rawBody</code>.
            </p>
            <pre
              tabIndex={0}
              aria-label="Verify webhook signature example"
              className="p-4 rounded-xl text-xs font-mono overflow-x-auto"
              style={{ backgroundColor: '#14201B', color: '#F3EBDD' }}
            >{`import { createHmac, timingSafeEqual } from 'node:crypto';

const expected = createHmac('sha256', WEBHOOK_SECRET)
  .update(\`\${t}.\${rawBody}\`)
  .digest('hex');

const valid = timingSafeEqual(
  Buffer.from(v1),
  Buffer.from(expected),
);`}</pre>
          </SikaCard>
        </section>

        <section aria-label="Sandbox Test Wallets">
          <SikaCard className="space-y-4">
            <h2 className="text-xl font-bold">Sandbox Test Wallets &amp; Cards</h2>
            <p className="text-sm opacity-85">
              Generated directly from <code className="font-mono">@sika/providers</code> (<code className="font-mono">SANDBOX_TEST_NUMBERS</code>):
            </p>
            <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Sandbox test wallets table">
              <table className="w-full text-left text-sm border-collapse">
                <thead>
                  <tr className="border-b" style={{ borderColor: '#CBBCA2' }}>
                    <th className="py-2 pr-4 font-bold">Test Input</th>
                    <th className="py-2 pr-4 font-bold">Rail</th>
                    <th className="py-2 pr-4 font-bold">Resolved Name</th>
                    <th className="py-2 font-bold">Simulated Outcome</th>
                  </tr>
                </thead>
                <tbody>
                  {SANDBOX_TEST_NUMBERS.map((w) => (
                    <tr key={w.input} className="border-b last:border-b-0" style={{ borderColor: '#DDD2BE' }}>
                      <td className="py-2.5 pr-4 font-mono text-xs font-semibold">{w.input}</td>
                      <td className="py-2.5 pr-4">{w.rail}</td>
                      <td className="py-2.5 pr-4">{w.resolvedName}</td>
                      <td className="py-2.5">{w.outcome}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </SikaCard>
        </section>

        <section aria-label="OpenAPI Reference">
          <SikaCard className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xl font-bold">API Reference ({openapiSpec.info.title} v{openapiSpec.info.version})</h2>
              <span className="text-xs font-mono px-2.5 py-1 rounded-full" style={{ backgroundColor: '#23305C', color: '#F3EBDD' }}>
                OpenAPI {openapiSpec.openapi}
              </span>
            </div>
            <div className="space-y-3">
              {paths.map(([pathStr, methods]) =>
                Object.entries(methods).map(([method, op]) => (
                  <div
                    key={`${method}-${pathStr}`}
                    className="p-4 rounded-xl border bg-white space-y-1.5"
                    style={{ borderColor: '#DDD2BE' }}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="text-xs font-bold uppercase px-2 py-0.5 rounded"
                        style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}
                      >
                        {method}
                      </span>
                      <code className="font-mono text-sm font-bold">{pathStr}</code>
                    </div>
                    <p className="text-sm font-semibold">{op.summary}</p>
                    {op.description && <p className="text-xs opacity-80">{op.description}</p>}
                  </div>
                )),
              )}
            </div>
          </SikaCard>
        </section>
      </main>
    </div>
  );
}
