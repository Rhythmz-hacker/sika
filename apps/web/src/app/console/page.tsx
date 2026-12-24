'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { AdinkraDiamond, KenteStripe, MoneyText, SikaButton, SikaCard } from '@sika/ui';
import { bffFetch } from '@/lib/browser-api';

interface ConsoleOverview {
  organizations: Array<{
    id: string;
    public_id: string;
    type: string;
    display_name: string;
    status: string;
    role: string;
  }>;
  activeOrganization: {
    id: string;
    public_id: string;
    type: string;
    display_name: string;
    status: string;
    role: string;
  } | null;
  apps: Array<{ id: string; name: string; description: string | null; webhook_url: string | null; created_at: string }>;
  connectedBusinesses: Array<{
    id: string;
    status: string;
    merchant_org_id: string;
    merchant_public_id: string;
    merchant_name: string;
    merchant_status: string;
    invited_owner_email: string | null;
  }>;
  sandboxPayments: Array<{
    reference: string;
    amount_minor: string;
    currency: string;
    rail: string;
    status: string;
    created_at: string;
  }>;
  requestLogs: Array<{
    id: string;
    method: string;
    path: string;
    status_code: number;
    duration_ms: number;
    request_id: string;
    created_at: string;
  }>;
}

interface ApiKeyItem {
  id: string;
  name: string;
  livemode: boolean;
  public_key: string;
  secret_prefix: string;
  revoked_at: string | null;
}

export default function DeveloperConsolePage() {
  const router = useRouter();
  const [data, setData] = useState<ConsoleOverview | null>(null);
  const [allOrgs, setAllOrgs] = useState<Array<{ id: string; type: string; displayName: string; memberRole: string }>>([]);
  const [selectedOrgId, setSelectedOrgId] = useState<string>('');
  const [tab, setTab] = useState<'overview' | 'keys' | 'simulator' | 'logs' | 'go-live'>('overview');
  const [keys, setKeys] = useState<ApiKeyItem[]>([]);
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Forms
  const [appName, setAppName] = useState('');
  const [appDesc, setAppDesc] = useState('');
  const [keyName, setKeyName] = useState('Sandbox App Key');
  const [simRef, setSimRef] = useState('');
  const [simOutcome, setSimOutcome] = useState<'approve' | 'decline' | 'timeout'>('approve');
  const [bizName, setBizName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerPhone, setOwnerPhone] = useState('');

  useEffect(() => {
    const onPageShow = (ev: PageTransitionEvent) => {
      if (ev.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  async function load(orgId?: string) {
    const qs = orgId ? `?orgId=${encodeURIComponent(orgId)}` : '';
    const [res, orgsRes] = await Promise.all([
      bffFetch<ConsoleOverview>(`/api/proxy/console/overview${qs}`),
      bffFetch<Array<{ id: string; type: string; displayName: string; memberRole: string }>>('/api/proxy/organizations'),
    ]);
    if (orgsRes.ok && Array.isArray(orgsRes.data)) {
      setAllOrgs(orgsRes.data);
    }
    if (res.ok) {
      setData(res.data);
      if (res.data.activeOrganization) {
        setSelectedOrgId(res.data.activeOrganization.id);
        const kRes = await bffFetch<ApiKeyItem[]>(
          `/api/proxy/organizations/${res.data.activeOrganization.id}/api-keys`,
        );
        if (kRes.ok) setKeys(kRes.data);
      }
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleLogout() {
    await bffFetch('/api/auth/logout', { method: 'POST' });
    router.replace('/login?reason=signed_out');
  }

  async function handleCreateApp(e: FormEvent) {
    e.preventDefault();
    if (!data?.activeOrganization) return;
    setError(null);
    const res = await bffFetch('/api/proxy/console/apps', {
      method: 'POST',
      body: JSON.stringify({ orgId: data.activeOrganization.id, name: appName, description: appDesc }),
    });
    if (!res.ok) {
      setError((res.data as { message?: string })?.message ?? 'Request failed');
      return;
    }
    setAppName('');
    setAppDesc('');
    setNotice('Sandbox app created.');
    await load(data.activeOrganization.id);
  }

  async function handleCreateKey(e: FormEvent) {
    e.preventDefault();
    if (!data?.activeOrganization) return;
    setError(null);
    const res = await bffFetch<{ secretKey: string }>(
      `/api/proxy/organizations/${data.activeOrganization.id}/api-keys`,
      {
        method: 'POST',
        body: JSON.stringify({ name: keyName, livemode: false }),
      },
    );
    if (!res.ok) {
      setError((res.data as { message?: string })?.message ?? 'Request failed');
      return;
    }
    setNewSecret(res.data.secretKey);
    await load(data.activeOrganization.id);
  }

  async function handleSimulate(e: FormEvent) {
    e.preventDefault();
    if (!data?.activeOrganization) return;
    setError(null);
    const res = await bffFetch<{ reference: string; status: string }>(
      '/api/proxy/console/sandbox/simulate',
      {
        method: 'POST',
        body: JSON.stringify({
          orgId: data.activeOrganization.id,
          paymentReference: simRef,
          outcome: simOutcome,
        }),
      },
    );
    if (!res.ok) {
      setError((res.data as { message?: string })?.message ?? 'Request failed');
      return;
    }
    setNotice(`Simulated ${simOutcome} on ${res.data.reference} → ${res.data.status}`);
    await load(data.activeOrganization.id);
  }

  async function handleTakeLive(e: FormEvent) {
    e.preventDefault();
    if (!data?.activeOrganization) return;
    setError(null);
    const res = await bffFetch<{ merchantPublicId: string; status: string }>(
      '/api/proxy/console/take-live',
      {
        method: 'POST',
        body: JSON.stringify({
          developerOrgId: data.activeOrganization.id,
          businessName: bizName,
          ownerFullName: ownerName,
          ownerEmail,
          ownerPhone,
        }),
      },
    );
    if (!res.ok) {
      setError((res.data as { message?: string })?.message ?? 'Request failed');
      return;
    }
    setNotice(
      `Invitation sent to ${ownerEmail} for ${bizName} (${res.data.merchantPublicId}). The business owner must sign in to accept terms, upload KYC, and add their payout account.`,
    );
    setBizName('');
    setOwnerName('');
    setOwnerEmail('');
    setOwnerPhone('');
    await load(data.activeOrganization.id);
  }

  const active = data?.activeOrganization;

  return (
    <div className="min-h-screen flex flex-col" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <KenteStripe />
      <div
        className="text-center text-xs font-bold py-1.5 px-4"
        style={{ backgroundColor: '#23305C', color: '#F3EBDD' }}
      >
        SIKA DEVELOPER CONSOLE — Sandbox &amp; API integration workspace (no balances or payouts here)
      </div>

      <header
        className="border-b px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3"
        style={{ backgroundColor: '#FBF7F0', borderColor: '#DDD2BE' }}
      >
        <div className="flex items-center gap-3">
          <Link href="/console" className="flex items-center gap-2 text-xl font-bold" style={{ color: '#0F3D2E' }}>
            <AdinkraDiamond size={20} />
            <span>Sika Console</span>
          </Link>
          {(allOrgs.length > 0 || (data && data.organizations.length > 0)) && (
            <select
              aria-label="Switch account"
              value={selectedOrgId}
              onChange={(e) => {
                const chosen = allOrgs.find((o) => o.id === e.target.value);
                if (chosen && chosen.type !== 'developer' && chosen.memberRole !== 'developer') {
                  router.push(`/dashboard?orgId=${encodeURIComponent(chosen.id)}`);
                  return;
                }
                void load(e.target.value);
              }}
              className="min-h-[44px] px-3 rounded-xl border bg-white text-sm font-semibold"
              style={{ borderColor: '#DDD2BE' }}
            >
              {(allOrgs.length > 0
                ? allOrgs.map((o) => ({ id: o.id, label: `${o.displayName} (${o.type})` }))
                : data!.organizations.map((o) => ({ id: o.id, label: `${o.display_name} (${o.type})` }))
              ).map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/developers"
            className="min-h-[44px] px-3 rounded-xl border flex items-center text-xs font-semibold"
            style={{ borderColor: '#DDD2BE' }}
          >
            API Docs
          </Link>
          <button
            type="button"
            onClick={handleLogout}
            className="min-h-[44px] px-4 rounded-xl text-sm font-semibold border cursor-pointer"
            style={{ borderColor: '#CBBCA2', color: '#B4442B' }}
          >
            Sign out
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto p-4 sm:p-6 space-y-5">
        {notice && (
          <div className="p-3 rounded-xl text-sm font-medium bg-[#0F3D2E]/10 text-[#0F3D2E]">
            {notice}
          </div>
        )}
        {error && (
          <div role="alert" className="p-3 rounded-xl text-sm font-medium bg-[#B4442B]/10 text-[#B4442B]">
            {error}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {(
            [
              ['overview', 'Overview & Apps'],
              ['keys', 'Sandbox Keys'],
              ['simulator', 'Sandbox Simulator'],
              ['logs', 'Request Logs'],
              ['go-live', 'Take this project live'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className="min-h-[44px] px-4 rounded-xl text-sm font-semibold border cursor-pointer"
              style={{
                backgroundColor: tab === id ? '#0F3D2E' : '#FBF7F0',
                color: tab === id ? '#F3EBDD' : '#14201B',
                borderColor: '#DDD2BE',
              }}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'overview' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <SikaCard>
              <h1 className="text-lg font-bold">Sandbox Apps ({active?.display_name ?? '—'})</h1>
              <form onSubmit={handleCreateApp} className="mt-3 flex flex-col sm:flex-row gap-2">
                <input
                  required
                  placeholder="App name (e.g. Checkout Web)"
                  value={appName}
                  onChange={(e) => setAppName(e.target.value)}
                  className="flex-1 min-h-[44px] px-3 rounded-xl border bg-white text-sm"
                  style={{ borderColor: '#DDD2BE' }}
                />
                <SikaButton type="submit">Create App</SikaButton>
              </form>
              <ul className="mt-4 space-y-2">
                {(data?.apps ?? []).length === 0 ? (
                  <li className="text-sm opacity-70">No apps created yet.</li>
                ) : (
                  data!.apps.map((a) => (
                    <li key={a.id} className="p-3 rounded-xl border bg-white/70" style={{ borderColor: '#E5DAC6' }}>
                      <p className="font-semibold text-sm">{a.name}</p>
                      {a.description && <p className="text-xs opacity-75">{a.description}</p>}
                    </li>
                  ))
                )}
              </ul>
            </SikaCard>

            <SikaCard>
              <h2 className="text-lg font-bold">Connected Businesses</h2>
              <p className="text-xs opacity-75 mt-1">
                Live payments always belong to a verified business merchant account.
              </p>
              <ul className="mt-4 space-y-2">
                {(data?.connectedBusinesses ?? []).length === 0 ? (
                  <li className="text-sm opacity-70">
                    No businesses connected yet. Use &ldquo;Take this project live&rdquo; when ready.
                  </li>
                ) : (
                  data!.connectedBusinesses.map((b) => (
                    <li key={b.id} className="p-3 rounded-xl border bg-white/70 flex items-center justify-between gap-2" style={{ borderColor: '#E5DAC6' }}>
                      <div>
                        <p className="font-semibold text-sm">
                          {b.merchant_name} ({b.merchant_public_id})
                        </p>
                        <p className="text-xs opacity-75">
                          Business: {b.merchant_status} · Link: {b.status}
                        </p>
                      </div>
                    </li>
                  ))
                )}
              </ul>
            </SikaCard>
          </div>
        )}

        {tab === 'keys' && (
          <SikaCard>
            <h2 className="text-lg font-bold">Sandbox API Keys</h2>
            <p className="text-xs opacity-75 mt-1">
              Test keys only (`pk_test_` / `sk_test_`). Live keys live under connected businesses after owner KYC.
            </p>
            {newSecret && (
              <div className="mt-3 p-3 rounded-xl border bg-[#E2A72E]/15 font-mono text-xs break-all" style={{ borderColor: '#E2A72E' }}>
                Copy your secret key now (shown once): <strong>{newSecret}</strong>
              </div>
            )}
            <form onSubmit={handleCreateKey} className="mt-3 flex flex-col sm:flex-row gap-2">
              <input
                value={keyName}
                onChange={(e) => setKeyName(e.target.value)}
                className="flex-1 min-h-[44px] px-3 rounded-xl border bg-white text-sm"
                style={{ borderColor: '#DDD2BE' }}
              />
              <SikaButton type="submit">Generate Test Key</SikaButton>
            </form>
            <div className="mt-4 space-y-2">
              {keys.map((k) => (
                <div key={k.id} className="p-3 rounded-xl border bg-white/70 text-xs flex justify-between" style={{ borderColor: '#E5DAC6' }}>
                  <span>
                    <strong>{k.name}</strong> · {k.public_key} · {k.secret_prefix}…
                  </span>
                  <span>{k.revoked_at ? 'Revoked' : k.livemode ? 'Live' : 'Test'}</span>
                </div>
              ))}
            </div>
          </SikaCard>
        )}

        {tab === 'simulator' && (
          <SikaCard>
            <h2 className="text-lg font-bold">Sandbox Simulator</h2>
            <p className="text-xs opacity-75 mt-1">
              Trigger approve, decline, or PIN timeout on a test payment to test your webhooks and UI.
            </p>
            <form onSubmit={handleSimulate} className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                required
                placeholder="Payment reference (SK-TEST-...)"
                value={simRef}
                onChange={(e) => setSimRef(e.target.value)}
                className="min-h-[44px] px-3 rounded-xl border bg-white text-sm"
                style={{ borderColor: '#DDD2BE' }}
              />
              <select
                value={simOutcome}
                onChange={(e) => setSimOutcome(e.target.value as 'approve' | 'decline' | 'timeout')}
                className="min-h-[44px] px-3 rounded-xl border bg-white text-sm"
                style={{ borderColor: '#DDD2BE' }}
              >
                <option value="approve">Approve payment</option>
                <option value="decline">Decline payment</option>
                <option value="timeout">PIN timeout (expire)</option>
              </select>
              <SikaButton type="submit">Run Simulation</SikaButton>
            </form>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="border-b" style={{ borderColor: '#DDD2BE' }}>
                    <th className="py-2 pr-3">Reference</th>
                    <th className="py-2 pr-3">Amount</th>
                    <th className="py-2 pr-3">Rail</th>
                    <th className="py-2">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.sandboxPayments ?? []).map((p) => (
                    <tr key={p.reference} className="border-b" style={{ borderColor: '#F0E7D8' }}>
                      <td className="py-2 pr-3 font-mono">{p.reference}</td>
                      <td className="py-2 pr-3"><MoneyText minor={p.amount_minor} /></td>
                      <td className="py-2 pr-3">{p.rail}</td>
                      <td className="py-2">{p.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </SikaCard>
        )}

        {tab === 'logs' && (
          <SikaCard>
            <h2 className="text-lg font-bold">API Request Logs</h2>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="border-b" style={{ borderColor: '#DDD2BE' }}>
                    <th className="py-2 pr-3">Method</th>
                    <th className="py-2 pr-3">Path</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">Duration</th>
                    <th className="py-2">Request ID</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.requestLogs ?? []).map((l) => (
                    <tr key={l.id} className="border-b" style={{ borderColor: '#F0E7D8' }}>
                      <td className="py-2 pr-3 font-bold">{l.method}</td>
                      <td className="py-2 pr-3 font-mono">{l.path}</td>
                      <td className="py-2 pr-3">{l.status_code}</td>
                      <td className="py-2 pr-3">{l.duration_ms}ms</td>
                      <td className="py-2 font-mono">{l.request_id}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </SikaCard>
        )}

        {tab === 'go-live' && (
          <SikaCard>
            <h2 className="text-lg font-bold">Take this project live</h2>
            <p className="text-sm opacity-75 mt-1">
              Developers never hold live keys in their own name. Invite the business owner below — they will sign in to accept terms, upload KYC documents, and add their payout account.
            </p>
            <form onSubmit={handleTakeLive} className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                required
                placeholder="Business name (e.g. Afua's Kitchen)"
                value={bizName}
                onChange={(e) => setBizName(e.target.value)}
                className="min-h-[44px] px-3 rounded-xl border bg-white text-sm"
                style={{ borderColor: '#DDD2BE' }}
              />
              <input
                required
                placeholder="Owner full name"
                value={ownerName}
                onChange={(e) => setOwnerName(e.target.value)}
                className="min-h-[44px] px-3 rounded-xl border bg-white text-sm"
                style={{ borderColor: '#DDD2BE' }}
              />
              <input
                required
                type="email"
                placeholder="Owner email"
                value={ownerEmail}
                onChange={(e) => setOwnerEmail(e.target.value)}
                className="min-h-[44px] px-3 rounded-xl border bg-white text-sm"
                style={{ borderColor: '#DDD2BE' }}
              />
              <input
                required
                placeholder="Owner Ghana phone (0244...)"
                value={ownerPhone}
                onChange={(e) => setOwnerPhone(e.target.value)}
                className="min-h-[44px] px-3 rounded-xl border bg-white text-sm"
                style={{ borderColor: '#DDD2BE' }}
              />
              <div className="sm:col-span-2">
                <SikaButton type="submit">Invite Business Owner to Go Live</SikaButton>
              </div>
            </form>
          </SikaCard>
        )}
      </main>
    </div>
  );
}
