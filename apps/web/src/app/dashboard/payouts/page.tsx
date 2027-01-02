'use client';

import { useEffect, useState } from 'react';
import { formatMinor } from '@sika/shared/money';
import { SikaCard } from '@sika/ui';
import { useDashboard } from '@/components/dashboard-context';
import { bffFetch } from '@/lib/browser-api';

interface PayoutTrackerRow {
  id: string;
  reference: string;
  amount_minor: string;
  fee_minor: string;
  currency: string;
  status: string;
  stage: 'scheduled' | 'approved' | 'sent' | 'received' | 'failed';
  expectedAt: string;
  delayReason: string | null;
  created_at: string;
}

const STAGES: Array<PayoutTrackerRow['stage']> = ['scheduled', 'approved', 'sent', 'received'];

export default function PayoutsPage() {
  const { org, livemode } = useDashboard();
  const [payouts, setPayouts] = useState<PayoutTrackerRow[]>([]);

  useEffect(() => {
    if (!org) return;
    bffFetch<PayoutTrackerRow[]>(
      `/api/proxy/organizations/${org.id}/payout-tracker?livemode=${livemode}`,
    ).then((res) => {
      if (res.ok && Array.isArray(res.data)) setPayouts(res.data);
    });
  }, [org, livemode]);

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Payout Tracker</h1>
      <SikaCard>
        {payouts.length === 0 ? (
          <p className="text-sm opacity-70">No payouts yet.</p>
        ) : (
          <div className="space-y-4">
            {payouts.map((po) => {
              const currentIdx = STAGES.indexOf(po.stage);
              return (
                <div key={po.id} className="p-3 rounded-xl border bg-white/75 space-y-2" style={{ borderColor: '#E5DAC6' }}>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span className="font-mono font-bold">{po.reference}</span>
                    <span className="font-bold">{formatMinor(po.amount_minor)}</span>
                  </div>
                  <div className="flex flex-wrap gap-2 text-xs">
                    {STAGES.map((st, idx) => (
                      <span
                        key={st}
                        className="px-2.5 py-1 rounded-full font-semibold capitalize"
                        style={{
                          backgroundColor:
                            po.stage === 'failed'
                              ? 'rgba(180,68,43,0.14)'
                              : idx <= currentIdx
                                ? '#0F3D2E'
                                : '#E9DFCD',
                          color:
                            po.stage === 'failed'
                              ? '#B4442B'
                              : idx <= currentIdx
                                ? '#F3EBDD'
                                : '#14201B',
                        }}
                      >
                        {st}
                      </span>
                    ))}
                  </div>
                  <p className="text-xs opacity-75">
                    Expected: {new Date(po.expectedAt).toLocaleString()}
                  </p>
                  {po.delayReason && (
                    <p className="text-xs font-semibold text-[#B4442B]">
                      Delay reason: {po.delayReason}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </SikaCard>
    </div>
  );
}
