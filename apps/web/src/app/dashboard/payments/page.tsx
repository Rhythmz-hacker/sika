'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { formatMinor } from '@sika/shared/money';
import { SikaCard } from '@sika/ui';
import { useDashboard } from '@/components/dashboard-context';
import { bffFetch } from '@/lib/browser-api';

interface PaymentRow {
  id: string;
  reference: string;
  merchant_reference: string | null;
  amount_minor: string;
  fee_minor: string;
  net_minor: string;
  rail: string;
  status: string;
  payer_name_resolved: string | null;
  payer_phone_e164: string | null;
  created_at: string;
}

export default function PaymentsListPage() {
  const { org, livemode } = useDashboard();
  const [payments, setPayments] = useState<PaymentRow[]>([]);

  useEffect(() => {
    if (!org) return;
    bffFetch<PaymentRow[]>(`/api/proxy/organizations/${org.id}/payments?livemode=${livemode}`).then(
      (res) => {
        if (res.ok && Array.isArray(res.data)) setPayments(res.data);
      },
    );
  }, [org, livemode]);

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Payments</h1>
      <SikaCard>
        {payments.length === 0 ? (
          <p className="text-sm opacity-70">No payments found in this mode.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead>
                <tr className="border-b opacity-70" style={{ borderColor: '#DDD2BE' }}>
                  <th className="py-2 pr-3">Reference</th>
                  <th className="py-2 pr-3">Payer</th>
                  <th className="py-2 pr-3">Rail</th>
                  <th className="py-2 pr-3">Amount</th>
                  <th className="py-2 pr-3">Net</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {payments.map((p) => (
                  <tr key={p.id} className="border-b last:border-b-0" style={{ borderColor: '#DDD2BE' }}>
                    <td className="py-2.5 pr-3 font-mono font-semibold">
                      <Link href={`/dashboard/payments/${p.reference}`} className="underline">
                        {p.reference}
                      </Link>
                    </td>
                    <td className="py-2.5 pr-3">{p.payer_name_resolved ?? p.payer_phone_e164 ?? '—'}</td>
                    <td className="py-2.5 pr-3 uppercase">{p.rail.replace('_', ' ')}</td>
                    <td className="py-2.5 pr-3 font-semibold">{formatMinor(p.amount_minor)}</td>
                    <td className="py-2.5 pr-3">{formatMinor(p.net_minor)}</td>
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
