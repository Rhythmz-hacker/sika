'use client';

import { useEffect, useState } from 'react';
import { formatMinor } from '@sika/shared/money';
import { SikaCard } from '@sika/ui';
import { useDashboard } from '@/components/dashboard-context';
import { bffFetch } from '@/lib/browser-api';

interface PayoutRow {
  id: string;
  reference: string;
  amount_minor: string;
  status: string;
  kind: string;
  bank_code: string | null;
  rail: string | null;
  account_last4: string;
  resolved_name: string | null;
  created_at: string;
}

export default function PayoutsPage() {
  const { org } = useDashboard();
  const [payouts, setPayouts] = useState<PayoutRow[]>([]);

  useEffect(() => {
    if (!org) return;
    bffFetch<PayoutRow[]>(`/api/proxy/organizations/${org.id}/payouts`).then((res) => {
      if (res.ok && Array.isArray(res.data)) setPayouts(res.data);
    });
  }, [org]);

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Payouts</h1>
      <SikaCard>
        {payouts.length === 0 ? (
          <p className="text-sm opacity-70">No payouts yet.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {payouts.map((po) => (
              <li key={po.id} className="flex justify-between border-b pb-2 last:border-b-0" style={{ borderColor: '#DDD2BE' }}>
                <span>
                  <strong className="font-mono">{po.reference}</strong> · {po.resolved_name} (••••{po.account_last4})
                </span>
                <span>
                  <strong>{formatMinor(po.amount_minor)}</strong> · {po.status}
                </span>
              </li>
            ))}
          </ul>
        )}
      </SikaCard>
    </div>
  );
}
