'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { formatMinor } from '@sika/shared/money';
import { MoneyText, SikaCard } from '@sika/ui';
import { useDashboard } from '@/components/dashboard-context';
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
}

export default function DashboardOverviewPage() {
  const { org, livemode } = useDashboard();
  const [data, setData] = useState<SummaryResponse | null>(null);

  useEffect(() => {
    if (!org) return;
    bffFetch<SummaryResponse>(`/api/proxy/organizations/${org.id}/dashboard?livemode=${livemode}`).then(
      (res) => {
        if (res.ok) setData(res.data);
      },
    );
  }, [org, livemode]);

  if (!data) {
    return <div className="text-sm opacity-75">Loading overview...</div>;
  }

  const maxVol = Math.max(
    1,
    ...data.volumeSeries.map((d) => Number(BigInt(d.volume_minor))),
  );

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

      {/* Volume Chart & Payment Mix */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <SikaCard>
          <h2 className="text-base font-bold mb-3">7-Day Volume</h2>
          {data.volumeSeries.length === 0 ? (
            <p className="text-sm opacity-70">No payments yet in this mode.</p>
          ) : (
            <div className="space-y-2">
              {data.volumeSeries.map((item) => {
                const pct = Math.max(4, Math.round((Number(item.volume_minor) / maxVol) * 100));
                return (
                  <div key={item.day} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span>{item.day}</span>
                      <span className="font-semibold">{formatMinor(item.volume_minor)}</span>
                    </div>
                    <div className="h-2.5 rounded-full bg-black/10 overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${pct}%`, backgroundColor: '#0F3D2E' }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </SikaCard>

        <SikaCard>
          <h2 className="text-base font-bold mb-3">Payment Mix</h2>
          {data.paymentMix.length === 0 ? (
            <p className="text-sm opacity-70">No rail breakdown yet.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {data.paymentMix.map((m) => (
                <li key={m.rail} className="flex items-center justify-between border-b pb-2 last:border-b-0" style={{ borderColor: '#DDD2BE' }}>
                  <span className="font-medium uppercase">{m.rail.replace('_', ' ')}</span>
                  <span>
                    {m.count} txns · <strong>{formatMinor(m.volume_minor)}</strong>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </SikaCard>
      </div>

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
