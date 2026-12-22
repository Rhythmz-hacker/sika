'use client';

import { useEffect, useState } from 'react';
import { formatMinor } from '@sika/shared/money';
import { SikaButton, SikaCard } from '@sika/ui';
import { useDashboard } from '@/components/dashboard-context';
import { bffFetch } from '@/lib/browser-api';

interface LinkRow {
  id: string;
  slug: string;
  title: string;
  amount_minor: string | null;
  use_count: number;
  active: boolean;
}

export default function PaymentLinksPage() {
  const { org, livemode } = useDashboard();
  const [links, setLinks] = useState<LinkRow[]>([]);
  const [title, setTitle] = useState('');
  const [amountPesewas, setAmountPesewas] = useState('');

  async function load() {
    if (!org) return;
    const res = await bffFetch<LinkRow[]>(
      `/api/proxy/organizations/${org.id}/payment-links?livemode=${livemode}`,
    );
    if (res.ok && Array.isArray(res.data)) setLinks(res.data);
  }

  useEffect(() => {
    void load();
  }, [org, livemode]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!org) return;
    await bffFetch(`/api/proxy/organizations/${org.id}/payment-links?livemode=${livemode}`, {
      method: 'POST',
      body: JSON.stringify({
        title,
        amountMinor: amountPesewas ? Number(amountPesewas) : undefined,
      }),
    });
    setTitle('');
    setAmountPesewas('');
    await load();
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Payment Links</h1>
      <SikaCard>
        <form onSubmit={handleCreate} className="flex flex-col sm:flex-row gap-3">
          <input
            required
            placeholder="Link title (e.g. Jollof Tray)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="flex-1 min-h-[44px] px-3 rounded-xl border bg-white"
          />
          <input
            type="number"
            placeholder="Amount in pesewas (e.g. 5000)"
            value={amountPesewas}
            onChange={(e) => setAmountPesewas(e.target.value)}
            className="w-full sm:w-56 min-h-[44px] px-3 rounded-xl border bg-white"
          />
          <SikaButton type="submit">Create Link</SikaButton>
        </form>
      </SikaCard>

      <SikaCard>
        {links.length === 0 ? (
          <p className="text-sm opacity-70">No payment links yet.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {links.map((l) => (
              <li key={l.id} className="flex justify-between border-b pb-2 last:border-b-0" style={{ borderColor: '#DDD2BE' }}>
                <div>
                  <strong>{l.title}</strong> · <span className="font-mono">pay.sika/{l.slug}</span>
                </div>
                <div>{l.amount_minor ? formatMinor(l.amount_minor) : 'Customer chooses'}</div>
              </li>
            ))}
          </ul>
        )}
      </SikaCard>
    </div>
  );
}
