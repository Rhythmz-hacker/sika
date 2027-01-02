'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { AdinkraDiamond, KenteStripe, SikaButton, SikaCard } from '@sika/ui';

interface ComponentHealth {
  component: string;
  name: string;
  status: 'operational' | 'degraded' | 'down';
  windows: {
    '5m': { total: number; successPct: number };
    '15m': { total: number; successPct: number };
    '60m': { total: number; successPct: number };
  };
  avgLatencyMs: number;
}

interface StatusPayload {
  overallStatus: 'operational' | 'degraded' | 'down';
  updatedAt: string;
  components: ComponentHealth[];
  activeIncidents: Array<{
    id: string;
    title: string;
    component_code: string;
    kind: string;
    severity: string;
    status: string;
    message: string;
    scheduled_for: string | null;
    created_at: string;
  }>;
  recentHistory: Array<{
    id: string;
    title: string;
    component_code: string;
    kind: string;
    severity: string;
    status: string;
    message: string;
    resolved_at: string | null;
    created_at: string;
  }>;
  dailySnapshots: Array<{
    component_code: string;
    day: string;
    status: 'operational' | 'degraded' | 'down';
    success_rate_pct: string;
  }>;
}

export default function PublicStatusPage() {
  const [data, setData] = useState<StatusPayload | null>(null);
  const [email, setEmail] = useState('');
  const [subMsg, setSubMsg] = useState<string | null>(null);
  const [subErr, setSubErr] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: StatusPayload | null) => {
        if (d) setData(d);
      })
      .catch(() => undefined);
  }, []);

  async function handleSubscribe(e: FormEvent) {
    e.preventDefault();
    setSubMsg(null);
    setSubErr(null);
    try {
      const res = await fetch('/api/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        setSubErr(body.message ?? 'Could not subscribe');
        return;
      }
      setEmail('');
      setSubMsg('Subscribed to Sika status updates.');
    } catch {
      setSubErr('Network error. Please try again.');
    }
  }

  const badgeStyle = (status: 'operational' | 'degraded' | 'down') =>
    status === 'operational'
      ? { backgroundColor: 'rgba(15,61,46,0.12)', color: '#0F3D2E' }
      : status === 'degraded'
        ? { backgroundColor: 'rgba(226,167,46,0.22)', color: '#7A5400' }
        : { backgroundColor: 'rgba(180,68,43,0.16)', color: '#B4442B' };

  return (
    <div className="min-h-[100dvh]" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <KenteStripe />
      <header className="border-b px-4 sm:px-6 lg:px-8 py-4" style={{ borderColor: '#DDD2BE', backgroundColor: '#FBF7F0' }}>
        <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <Link href="/" className="flex items-center gap-2 font-bold text-lg min-h-[44px]">
            <AdinkraDiamond size={20} />
            <span>Sika Status</span>
          </Link>
          <div className="flex items-center gap-3 text-sm">
            <Link href="/developers" className="underline min-h-[44px] flex items-center">
              Developers
            </Link>
            <Link href="/login" className="underline min-h-[44px] flex items-center">
              Sign in
            </Link>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        <SikaCard>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-2xl sm:text-3xl font-bold">
                {!data
                  ? 'Checking Sika network status…'
                  : data.overallStatus === 'operational'
                    ? 'All Systems Operational'
                    : data.overallStatus === 'degraded'
                      ? 'Partial Network Degradation'
                      : 'Service Disruption Detected'}
              </h1>
              <p className="text-sm opacity-75 mt-1">
                Live health across MTN MoMo, Telecel Cash, AT Money, Cards, and Payouts.
                {data?.updatedAt ? ` Updated ${new Date(data.updatedAt).toLocaleTimeString()}.` : ''}
              </p>
            </div>
            {data && (
              <span
                className="px-3 py-1.5 rounded-full text-sm font-bold uppercase"
                style={badgeStyle(data.overallStatus)}
              >
                {data.overallStatus}
              </span>
            )}
          </div>
        </SikaCard>

        {data && data.activeIncidents.length > 0 && (
          <SikaCard>
            <h2 className="text-lg font-bold mb-3">Active Incidents &amp; Maintenance</h2>
            <div className="space-y-3">
              {data.activeIncidents.map((inc) => (
                <div key={inc.id} className="p-3 rounded-xl border bg-white/80" style={{ borderColor: '#E5DAC6' }}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-sm">{inc.title}</p>
                    <span className="text-xs font-mono uppercase px-2 py-0.5 rounded bg-[#E2A72E]/25">
                      {inc.kind} · {inc.status}
                    </span>
                  </div>
                  <p className="text-sm opacity-80 mt-1">{inc.message}</p>
                </div>
              ))}
            </div>
          </SikaCard>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {(data?.components ?? []).map((comp) => (
            <SikaCard key={comp.component}>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-bold">{comp.name}</h2>
                <span
                  className="px-2.5 py-1 rounded-full text-xs font-bold uppercase"
                  style={badgeStyle(comp.status)}
                >
                  {comp.status}
                </span>
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                <div className="p-2 rounded-lg bg-white/70 border" style={{ borderColor: '#E5DAC6' }}>
                  <p className="opacity-65">5 min</p>
                  <p className="font-bold">{comp.windows['5m'].successPct}%</p>
                </div>
                <div className="p-2 rounded-lg bg-white/70 border" style={{ borderColor: '#E5DAC6' }}>
                  <p className="opacity-65">15 min</p>
                  <p className="font-bold">{comp.windows['15m'].successPct}%</p>
                </div>
                <div className="p-2 rounded-lg bg-white/70 border" style={{ borderColor: '#E5DAC6' }}>
                  <p className="opacity-65">60 min</p>
                  <p className="font-bold">{comp.windows['60m'].successPct}%</p>
                </div>
              </div>
              <p className="text-xs opacity-70 mt-2">Avg latency: {comp.avgLatencyMs} ms</p>
            </SikaCard>
          ))}
        </div>

        <SikaCard>
          <h2 className="text-lg font-bold">Subscribe to Status Updates</h2>
          <p className="text-sm opacity-75 mt-1">
            Get email notifications whenever a Mobile Money network or payout rail changes status.
          </p>
          <form onSubmit={handleSubscribe} className="mt-3 flex flex-col sm:flex-row gap-3">
            <input
              type="email"
              required
              aria-label="Email for status updates"
              placeholder="ops@yourbusiness.gh"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="flex-1 min-h-[44px] px-3 rounded-xl border bg-white"
              style={{ borderColor: '#DDD2BE' }}
            />
            <SikaButton type="submit">Subscribe</SikaButton>
          </form>
          {subMsg && <p className="text-sm font-semibold text-[#0F3D2E] mt-2">{subMsg}</p>}
          {subErr && <p className="text-sm font-semibold text-[#B4442B] mt-2">{subErr}</p>}
        </SikaCard>

        <SikaCard>
          <h2 className="text-lg font-bold mb-2">90-Day Incident History</h2>
          {!data || data.recentHistory.length === 0 ? (
            <p className="text-sm opacity-70">No incidents recorded in the last 90 days.</p>
          ) : (
            <div className="space-y-2 text-sm">
              {data.recentHistory.map((h) => (
                <div key={h.id} className="p-3 rounded-xl border bg-white/70 flex flex-wrap justify-between gap-2" style={{ borderColor: '#E5DAC6' }}>
                  <div>
                    <p className="font-semibold">{h.title}</p>
                    <p className="text-xs opacity-75">{h.message}</p>
                  </div>
                  <span className="text-xs font-mono uppercase">{h.status}</span>
                </div>
              ))}
            </div>
          )}
        </SikaCard>
      </main>
    </div>
  );
}
