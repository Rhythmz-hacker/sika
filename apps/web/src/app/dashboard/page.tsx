'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { formatMinor } from '@sika/shared/money';
import { MoneyText, SikaCard } from '@sika/ui';
import { useDashboard } from '@/components/dashboard-context';
import { MerchantCharts, type DashboardChartsData } from '@/components/merchant-charts';
import { bffFetch } from '@/lib/browser-api';

interface SummaryResponse {
  balances: {
    available: { balanceMinor: string; availableMinor: string };
    pending: { balanceMinor: string; availableMinor: string };
    reserve: { balanceMinor: string; availableMinor: string };
  };
  today: {
    successful_count: number;
    attempted_count: number;
    volume_minor: string;
    success_rate_pct: string;
  };
  volumeSeries: Array<{ day: string; volume_minor: string; count: number }>;
  paymentMix: Array<{ rail: string; count: number; volume_minor: string }>;
  recentPayments: Array<{
    id: string;
    reference: string;
    amount_minor: string;
    net_minor: string;
    rail: string;
    status: string;
    payer_name_resolved: string | null;
    created_at: string;
  }>;
  charts?: DashboardChartsData;
}

export default function DashboardOverviewPage() {
  const { org, livemode } = useDashboard();
  const [data, setData] = useState<SummaryResponse | null>(null);
  const [health, setHealth] = useState<{
    healthy: boolean;
    webhookFailures24h: number;
    apiErrors24h: number;
    expiringDocsCount: number;
    issues: Array<{ code: string; severity: string; title: string; fixHref: string }>;
  } | null>(null);
  const [days, setDays] = useState<7 | 30 | 90>(30);

  useEffect(() => {
    if (!org) return;
    bffFetch<SummaryResponse>(
      `/api/proxy/organizations/${org.id}/dashboard?livemode=${livemode}&days=${days}`,
    ).then((res) => {
      if (res.ok) setData(res.data);
    });
    bffFetch<NonNullable<typeof health>>(
      `/api/proxy/organizations/${org.id}/integration-health?livemode=${livemode}`,
    ).then((res) => {
      if (res.ok) setHealth(res.data);
    });
  }, [org, livemode, days]);

  if (!data) {
    return <div className="text-sm opacity-75">Loading overview...</div>;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold">
          Akwaaba, <span className="font-accent">{org?.displayName}</span>
        </h1>
        <p className="text-sm opacity-75">
          Today&apos;s volume: <MoneyText minor={data.today.volume_minor} className="font-semibold" /> ·{' '}
          {data.today.successful_count}/{data.today.attempted_count} succeeded ({data.today.success_rate_pct}%)
        </p>
      </div>

      {/* Balances */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <SikaCard>
          <p className="text-xs font-semibold uppercase opacity-70">Available Balance</p>
          <p className="text-2xl font-bold mt-1" style={{ color: '#0F3D2E' }}>
            <MoneyText minor={data.balances.available.availableMinor} />
          </p>
        </SikaCard>
        <SikaCard>
          <p className="text-xs font-semibold uppercase opacity-70">Pending Settlement</p>
          <p className="text-2xl font-bold mt-1" style={{ color: '#23305C' }}>
            <MoneyText minor={data.balances.pending.availableMinor} />
          </p>
        </SikaCard>
        <SikaCard>
          <p className="text-xs font-semibold uppercase opacity-70">Reserve</p>
          <p className="text-2xl font-bold mt-1" style={{ color: '#B4442B' }}>
            <MoneyText minor={data.balances.reserve.availableMinor} />
          </p>
        </SikaCard>
      </div>

      {/* Integration Health (Step 11E) */}
      {health && (
        <SikaCard>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold">Integration Health</h2>
              <p className="text-xs opacity-75">
                Webhooks (24h failed: {health.webhookFailures24h}) · API errors (24h: {health.apiErrors24h}) · Expiring KYC docs: {health.expiringDocsCount}
              </p>
            </div>
            <span
              className="px-2.5 py-1 rounded-full text-xs font-bold uppercase"
              style={{
                backgroundColor: health.healthy ? 'rgba(15,61,46,0.12)' : 'rgba(226,167,46,0.22)',
                color: health.healthy ? '#0F3D2E' : '#7A5400',
              }}
            >
              {health.healthy ? 'Healthy' : 'Needs Attention'}
            </span>
          </div>
          {health.issues.length > 0 && (
            <div className="mt-3 space-y-2">
              {health.issues.map((iss) => (
                <div key={iss.code} className="p-2.5 rounded-xl border bg-white/75 flex flex-wrap items-center justify-between gap-2 text-xs" style={{ borderColor: '#E5DAC6' }}>
                  <span>{iss.title}</span>
                  <Link href={iss.fixHref} className="font-semibold underline text-[#0F3D2E]">
                    Fix this →
                  </Link>
                </div>
              ))}
            </div>
          )}
        </SikaCard>
      )}

      {/* Merchant Analytics Charts */}
      {data.charts && (
        <MerchantCharts charts={data.charts} days={days} onDaysChange={setDays} livemode={livemode} />
      )}

      {/* Recent Payments */}
      <SikaCard>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-base font-bold">Recent Payments</h2>
          <Link href="/dashboard/payments" className="text-sm font-semibold underline min-h-[44px] flex items-center">
            View all
          </Link>
        </div>
        {data.recentPayments.length === 0 ? (
          <p className="text-sm opacity-70">No payments yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead>
                <tr className="border-b opacity-70" style={{ borderColor: '#DDD2BE' }}>
                  <th className="py-2 pr-3">Reference</th>
                  <th className="py-2 pr-3">Customer</th>
                  <th className="py-2 pr-3">Rail</th>
                  <th className="py-2 pr-3">Amount</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.recentPayments.map((p) => (
                  <tr key={p.id} className="border-b last:border-b-0" style={{ borderColor: '#DDD2BE' }}>
                    <td className="py-2.5 pr-3 font-mono font-semibold">
                      <Link href={`/dashboard/payments/${p.reference}`} className="underline">
                        {p.reference}
                      </Link>
                    </td>
                    <td className="py-2.5 pr-3">{p.payer_name_resolved ?? '—'}</td>
                    <td className="py-2.5 pr-3 uppercase">{p.rail.replace('_', ' ')}</td>
                    <td className="py-2.5 pr-3 font-semibold">{formatMinor(p.amount_minor)}</td>
                    <td className="py-2.5 font-semibold capitalize">{p.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SikaCard>
    </div>
  );
}
