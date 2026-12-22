'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { formatMinor } from '@sika/shared/money';
import { KenteStripe, SikaButton, SikaCard } from '@sika/ui';
import { bffFetch } from '@/lib/browser-api';

type Tab = 'providers' | 'fraud' | 'recon' | 'settlements';

interface ProviderHealth {
  id: string;
  code: string;
  name: string;
  kind: string;
  active: boolean;
  attempts_24h: number;
  succeeded_24h: number;
  failed_24h: number;
}

interface RoutingRule {
  id: string;
  rail: string;
  provider_code: string;
  provider_name: string;
  mode: string;
  priority: number;
  traffic_percent: number;
  livemode: boolean;
  active: boolean;
}

interface ReviewCase {
  id: string;
  status: string;
  score: number;
  risk_decision: string;
  subject_type: string;
  subject_id: string;
  opened_at: string;
}

interface ReconRun {
  id: string;
  kind: string;
  provider_code: string | null;
  provider_name: string | null;
  matched_count: number;
  exception_count: number;
  started_at: string;
}

interface SettlementData {
  batches: Array<{
    id: string;
    organization_name: string;
    organization_public_id: string;
    currency: string;
    net_minor: string;
    status: string;
    created_at: string;
  }>;
  payouts: Array<{
    id: string;
    reference: string;
    organization_name: string;
    currency: string;
    amount_minor: string;
    status: string;
  }>;
}

export default function OpsConsolePage() {
  const [tab, setTab] = useState<Tab>('providers');
  const [error, setError] = useState('');
  const [providers, setProviders] = useState<ProviderHealth[]>([]);
  const [rules, setRules] = useState<RoutingRule[]>([]);
  const [cases, setCases] = useState<ReviewCase[]>([]);
  const [runs, setRuns] = useState<ReconRun[]>([]);
  const [settlements, setSettlements] = useState<SettlementData>({ batches: [], payouts: [] });

  async function loadAll() {
    setError('');
    const [pRes, rRes, cRes, recRes, sRes] = await Promise.all([
      bffFetch<ProviderHealth[]>('/api/proxy/ops/providers/health'),
      bffFetch<RoutingRule[]>('/api/proxy/ops/routing-rules'),
      bffFetch<ReviewCase[]>('/api/proxy/ops/review-cases?status=open'),
      bffFetch<ReconRun[]>('/api/proxy/ops/reconciliation/runs'),
      bffFetch<SettlementData>('/api/proxy/ops/settlements'),
    ]);
    if (pRes.status === 401) {
      window.location.href = '/login?reason=session_ended';
      return;
    }
    if (pRes.status === 403) {
      setError('Platform staff access required for the Internal Ops Console.');
      return;
    }
    if (pRes.ok && Array.isArray(pRes.data)) setProviders(pRes.data);
    if (rRes.ok && Array.isArray(rRes.data)) setRules(rRes.data);
    if (cRes.ok && Array.isArray(cRes.data)) setCases(cRes.data);
    if (recRes.ok && Array.isArray(recRes.data)) setRuns(recRes.data);
    if (sRes.ok && sRes.data?.batches) setSettlements(sRes.data);
  }

  useEffect(() => {
    void loadAll();
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        window.location.reload();
      }
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  async function toggleRule(rule: RoutingRule) {
    const res = await bffFetch(`/api/proxy/ops/routing-rules/${rule.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ active: !rule.active }),
    });
    if (!res.ok) {
      setError('Could not update routing rule');
      return;
    }
    await loadAll();
  }

  async function decideCase(caseId: string, decision: 'approved' | 'blocked') {
    const res = await bffFetch(`/api/proxy/ops/review-cases/${caseId}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision, note: `Ops ${decision}` }),
    });
    if (!res.ok) {
      setError('Could not update review case');
      return;
    }
    await loadAll();
  }

  async function approvePayout(payoutId: string) {
    const res = await bffFetch(`/api/proxy/ops/payouts/${payoutId}/approve`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      setError('Could not approve payout');
      return;
    }
    await loadAll();
  }

  async function releaseBatch(batchId: string) {
    const res = await bffFetch(`/api/proxy/ops/settlements/${batchId}/release`, {
      method: 'POST',
      body: JSON.stringify({ livemode: true }),
    });
    if (!res.ok) {
      setError('Could not release held settlement batch');
      return;
    }
    await loadAll();
  }

  return (
    <div className="min-h-screen" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <KenteStripe />
      <header className="px-6 py-4 border-b flex items-center justify-between" style={{ borderColor: '#DDD2BE' }}>
        <div className="flex items-center gap-3">
          <span className="text-xl font-extrabold" style={{ color: '#0F3D2E' }}>
            Sika Ops Console
          </span>
          <span className="text-xs px-2 py-1 rounded-full font-semibold" style={{ backgroundColor: '#23305C', color: '#F3EBDD' }}>
            INTERNAL
          </span>
        </div>
        <div className="flex items-center gap-3">
          <Link href="/dashboard" className="text-sm font-semibold underline min-h-[44px] flex items-center">
            Merchant Dashboard
          </Link>
          <button
            type="button"
            onClick={async () => {
              await bffFetch('/api/auth/logout', { method: 'POST' });
              window.location.replace('/login?reason=signed_out');
            }}
            className="min-h-[44px] px-4 rounded-xl text-sm font-semibold border cursor-pointer"
            style={{ borderColor: '#CBBCA2' }}
          >
            Sign out
          </button>
        </div>
      </header>

      <main className="max-w-6xl mx-auto p-6 space-y-6">
        {error && (
          <div role="alert" className="p-3 rounded-xl text-sm font-medium" style={{ backgroundColor: '#B4442B', color: '#F3EBDD' }}>
            {error}
          </div>
        )}

        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Ops sections">
          {(
            [
              ['providers', 'Providers & Routing'],
              ['fraud', `Fraud Queue (${cases.length})`],
              ['recon', `Reconciliation (${runs.length})`],
              ['settlements', 'Settlements & Payouts'],
            ] as const
          ).map(([id, label]) => (
            <SikaButton
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              variant={tab === id ? 'primary' : 'secondary'}
              onClick={() => setTab(id)}
            >
              {label}
            </SikaButton>
          ))}
        </div>

        {tab === 'providers' && (
          <div className="space-y-6">
            <SikaCard className="space-y-3">
              <h1 className="text-lg font-bold">Provider Health (24h)</h1>
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {providers.map((p) => (
                  <div key={p.id} className="p-3 rounded-xl border bg-white" style={{ borderColor: '#DDD2BE' }}>
                    <div className="font-bold">{p.name}</div>
                    <div className="text-xs opacity-70">{p.code} · {p.kind}</div>
                    <div className="mt-2 text-sm">
                      24h: <strong>{p.succeeded_24h}</strong> ok / <strong>{p.failed_24h}</strong> failed
                    </div>
                  </div>
                ))}
              </div>
            </SikaCard>

            <SikaCard className="space-y-3">
              <h2 className="text-lg font-bold">Routing Rules</h2>
              <ul className="space-y-2 text-sm">
                {rules.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 border-b pb-2 last:border-b-0" style={{ borderColor: '#DDD2BE' }}>
                    <div>
                      <strong>{r.rail}</strong> → {r.provider_name} · priority {r.priority} · {r.traffic_percent}% ·{' '}
                      <span>{r.livemode ? 'live' : 'test'}</span>
                    </div>
                    <SikaButton type="button" variant="secondary" onClick={() => toggleRule(r)}>
                      {r.active ? 'Disable' : 'Enable'}
                    </SikaButton>
                  </li>
                ))}
              </ul>
            </SikaCard>
          </div>
        )}

        {tab === 'fraud' && (
          <SikaCard className="space-y-3">
            <h1 className="text-lg font-bold">Open Fraud Review Cases</h1>
            {cases.length === 0 ? (
              <p className="text-sm opacity-75">No open review cases.</p>
            ) : (
              <ul className="space-y-3 text-sm">
                {cases.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 border-b pb-3 last:border-b-0" style={{ borderColor: '#DDD2BE' }}>
                    <div>
                      <div className="font-bold">{c.subject_type} · score {c.score}</div>
                      <div className="font-mono text-xs opacity-75">{c.subject_id}</div>
                    </div>
                    <div className="flex gap-2">
                      <SikaButton type="button" onClick={() => decideCase(c.id, 'approved')}>
                        Approve
                      </SikaButton>
                      <SikaButton type="button" variant="danger" onClick={() => decideCase(c.id, 'blocked')}>
                        Block
                      </SikaButton>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </SikaCard>
        )}

        {tab === 'recon' && (
          <SikaCard className="space-y-3">
            <h1 className="text-lg font-bold">Reconciliation Runs</h1>
            {runs.length === 0 ? (
              <p className="text-sm opacity-75">No reconciliation runs yet.</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {runs.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between border-b pb-2 last:border-b-0" style={{ borderColor: '#DDD2BE' }}>
                    <span>
                      <strong>{r.provider_name ?? 'All'}</strong> ({r.kind}) · matched {r.matched_count} · exceptions{' '}
                      {r.exception_count}
                    </span>
                    <span className="text-xs opacity-75">{new Date(r.started_at).toLocaleString()}</span>
                  </li>
                ))}
              </ul>
            )}
          </SikaCard>
        )}

        {tab === 'settlements' && (
          <div className="space-y-6">
            <SikaCard className="space-y-3">
              <h1 className="text-lg font-bold">Settlement Batches</h1>
              {settlements.batches.length === 0 ? (
                <p className="text-sm opacity-75">No settlement batches yet.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {settlements.batches.map((b) => (
                    <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 last:border-b-0" style={{ borderColor: '#DDD2BE' }}>
                      <span>
                        <strong>{b.organization_name}</strong> ({b.organization_public_id})
                      </span>
                      <span className="flex items-center gap-2">
                        {formatMinor(b.net_minor)} · <strong>{b.status}</strong>
                        {b.status === 'held' && (
                          <SikaButton type="button" variant="secondary" onClick={() => releaseBatch(b.id)}>
                            Release Hold
                          </SikaButton>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </SikaCard>

            <SikaCard className="space-y-3">
              <h2 className="text-lg font-bold">Merchant Payouts</h2>
              {settlements.payouts.length === 0 ? (
                <p className="text-sm opacity-75">No payouts queued.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {settlements.payouts.map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 last:border-b-0" style={{ borderColor: '#DDD2BE' }}>
                      <span>
                        <code className="font-mono">{p.reference}</code> · {p.organization_name} ·{' '}
                        {formatMinor(p.amount_minor)} · <strong>{p.status}</strong>
                      </span>
                      {p.status === 'pending' && (
                        <SikaButton type="button" onClick={() => approvePayout(p.id)}>
                          Approve Payout
                        </SikaButton>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </SikaCard>
          </div>
        )}
      </main>
    </div>
  );
}
