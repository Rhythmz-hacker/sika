'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatMinor } from '@sika/shared/money';
import { AdinkraDiamond, KenteStripe, MoneyText, SIKA_CHART_THEME, SikaButton, SikaCard } from '@sika/ui';
import { ControlFinancePanel, ControlTransactionsPanel } from '@/components/control-txns-finance';
import {
  ControlProvidersSystemPanel,
  ControlRiskPanel,
  ControlStep9Panel,
  ControlWalletsSusuPanel,
} from '@/components/control-steps-6-9';
import {
  ControlCustomer360Panel,
  ControlRegulatoryStatusHealthPanel,
} from '@/components/control-step11';
import { canAccessControlTab } from '@/lib/control-permissions';
import { bffFetch } from '@/lib/browser-api';

interface ControlHome {
  days: number;
  headline: {
    gmvMinor: string;
    revenueMinor: string;
    paymentCount: number;
    successRatePct: number;
    activeMerchants: number;
    newMerchants: number;
    walletUsers: number;
    customerFundsHeldMinor: string;
  };
  charts: {
    moneyInOut: Array<{ day: string; money_in_minor: string; money_out_minor: string; revenue_minor: string }>;
    networkMix: Array<{ bucket: string; count: number; volume_minor: string }>;
    topMerchants: Array<{ id: string; display_name: string; public_id: string; volume_minor: string; count: number }>;
    busiestHours: Array<{ hour: number; count: number }>;
  };
  needsAttention: {
    kyc_waiting: number;
    fraud_open: number;
    payouts_pending: number;
    recon_exceptions: number;
    failed_webhooks: number;
    pool_balanced: boolean;
    active_super_admins?: number;
  };
  providers: Array<{ id: string; code: string; name: string; circuit_state: string }>;
}

interface MerchantRow {
  id: string;
  public_id: string;
  type: string;
  display_name: string;
  status: string;
  risk_tier: string;
  kyc_status: string | null;
  live_volume_minor: string;
  developer_count: number;
}

interface MerchantProfile {
  organization: { id: string; public_id: string; display_name: string; legal_name: string | null; status: string };
  businessProfile: { business_type: string; business_tier: string; kyc_status: string; flag_notes: string | null } | null;
  documents: Array<{
    id: string;
    doc_type: string;
    status: string;
    rejection_reason: string | null;
    requested_more_note: string | null;
    signedUrl: string;
  }>;
  connectedDevelopers: Array<{ id: string; developer_org_name: string; developer_public_id: string; status: string }>;
  auditLogs: Array<{ id: string; action: string; actor_type: string; created_at: string }>;
}

interface KycQueueRow {
  id: string;
  public_id: string;
  display_name: string;
  org_status: string;
  business_tier: string;
  business_type: string;
  kyc_status: string;
  name_match_flagged: boolean;
  duplicate_flagged: boolean;
  flag_notes: string | null;
}

interface DevPartnerData {
  developers: Array<{ id: string; public_id: string; display_name: string; status: string; connected_businesses: number }>;
  partners: Array<{ id: string; public_id: string; display_name: string; status: string; kyc_status: string | null; submerchant_count: number }>;
  goLiveRequests: Array<{
    id: string;
    status: string;
    developer_name: string;
    merchant_name: string;
    merchant_public_id: string;
    merchant_status: string;
    merchant_kyc_status: string | null;
  }>;
}

const PIE_COLORS = ['#E2A72E', '#0072B2', '#B4442B', '#0F3D2E'];

export default function SikaControlPage() {
  const router = useRouter();
  const [role, setRole] = useState<string>('');
  const [roles, setRoles] = useState<string[]>([]);
  const [tab, setTab] = useState<
    | 'home'
    | 'merchants'
    | 'kyc'
    | 'developers'
    | 'transactions'
    | 'finance'
    | 'risk'
    | 'wallets'
    | 'providers'
    | 'step9'
    | 'customer360'
    | 'step11'
  >('home');
  const [customer360Phone, setCustomer360Phone] = useState('');
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const [home, setHome] = useState<ControlHome | null>(null);
  const [merchants, setMerchants] = useState<MerchantRow[]>([]);
  const [selectedMerchant, setSelectedMerchant] = useState<MerchantProfile | null>(null);
  const [kycQueue, setKycQueue] = useState<KycQueueRow[]>([]);
  const [devData, setDevData] = useState<DevPartnerData | null>(null);
  const [searchQ, setSearchQ] = useState('');
  const [searchRes, setSearchRes] = useState<{
    payments: Array<{ reference: string; amount_minor: string; status: string; merchant_name: string }>;
    organizations: Array<{ id: string; public_id: string; display_name: string; status: string }>;
    users: Array<{ id: string; full_name: string; email: string | null; phone_e164: string | null }>;
    customers?: Array<{ phone_e164: string; masked_phone: string; payment_count: number }>;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onPageShow = (ev: PageTransitionEvent) => {
      if (ev.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  async function loadAll(selectedDays = days) {
    setError(null);
    const [meRes, homeRes, merchRes, kycRes, devRes] = await Promise.all([
      bffFetch<{ platformRole: string; platformRoles?: string[] }>('/api/proxy/control/me'),
      bffFetch<ControlHome>(`/api/proxy/control/home?days=${selectedDays}`),
      bffFetch<MerchantRow[]>('/api/proxy/control/merchants'),
      bffFetch<KycQueueRow[]>('/api/proxy/control/kyc-queue?status=in_review'),
      bffFetch<DevPartnerData>('/api/proxy/control/developers'),
    ]);
    if (meRes.ok) {
      setRole(meRes.data.platformRole);
      setRoles(meRes.data.platformRoles ?? [meRes.data.platformRole]);
    }
    if (homeRes.ok) setHome(homeRes.data);
    if (merchRes.ok) setMerchants(merchRes.data);
    if (kycRes.ok) setKycQueue(kycRes.data);
    if (devRes.ok) setDevData(devRes.data);
  }

  useEffect(() => {
    void loadAll(days);
  }, [days]);

  async function handleSearch(e: FormEvent) {
    e.preventDefault();
    if (!searchQ.trim()) {
      setSearchRes(null);
      return;
    }
    const res = await bffFetch<NonNullable<typeof searchRes>>(
      `/api/proxy/control/search?q=${encodeURIComponent(searchQ)}`,
    );
    if (res.ok) setSearchRes(res.data);
  }

  async function openMerchant(orgId: string) {
    const res = await bffFetch<MerchantProfile>(`/api/proxy/control/merchants/${orgId}`);
    if (res.ok) {
      setSelectedMerchant(res.data);
      setTab('merchants');
    } else {
      setError((res.data as { message?: string })?.message ?? 'Request failed');
    }
  }

  async function decideDoc(docId: string, decision: 'approved' | 'rejected' | 'request_more') {
    const reason =
      decision === 'approved' ? undefined : 'Please upload a clearer, valid copy';
    const res = await bffFetch(`/api/proxy/control/kyc-documents/${docId}/decision`, {
      method: 'POST',
      body: JSON.stringify({ decision, reason }),
    });
    if (!res.ok) {
      setError((res.data as { message?: string })?.message ?? 'Request failed');
      return;
    }
    setNotice(`Document marked ${decision}.`);
    if (selectedMerchant) await openMerchant(selectedMerchant.organization.id);
    await loadAll();
  }

  async function decideOrgKyc(orgId: string, decision: 'approved' | 'rejected') {
    const res = await bffFetch(`/api/proxy/control/organizations/${orgId}/kyc-decision`, {
      method: 'POST',
      body: JSON.stringify({
        decision,
        notes: decision === 'approved' ? 'Approved in Sika Control' : 'KYC requirements not met',
      }),
    });
    if (!res.ok) {
      setError((res.data as { message?: string })?.message ?? 'Request failed');
      return;
    }
    setNotice(`Organization KYC ${decision}.`);
    await loadAll();
    if (selectedMerchant?.organization.id === orgId) await openMerchant(orgId);
  }

  async function decideTechLink(linkId: string, decision: 'active' | 'revoked') {
    const res = await bffFetch(`/api/proxy/control/go-live-requests/${linkId}/tech-decision`, {
      method: 'POST',
      body: JSON.stringify({ decision, notes: `Tech check ${decision}` }),
    });
    if (!res.ok) {
      setError((res.data as { message?: string })?.message ?? 'Request failed');
      return;
    }
    setNotice(`Developer go-live link marked ${decision}.`);
    await loadAll();
  }

  async function handleLogout() {
    await bffFetch('/api/auth/logout', { method: 'POST' });
    router.replace('/login?reason=signed_out');
  }

  return (
    <div className="min-h-screen flex flex-col" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <KenteStripe />

      <header
        className="border-b px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3"
        style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD', borderColor: '#0B2D22' }}
      >
        <div className="flex items-center gap-3">
          <Link href="/control" className="flex items-center gap-2 text-lg font-bold">
            <AdinkraDiamond size={20} />
            <span>Sika Control</span>
          </Link>
          <span className="text-xs px-2.5 py-1 rounded-full bg-white/15 font-semibold">
            {role || 'staff'}
          </span>
        </div>

        <form onSubmit={handleSearch} className="flex-1 max-w-md flex gap-2">
          <input
            aria-label="Global search"
            placeholder="Search payment ref, MID, phone, email..."
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            className="flex-1 min-h-[44px] px-3 rounded-xl text-sm text-[#14201B] bg-white"
          />
          <button
            type="submit"
            className="min-h-[44px] px-4 rounded-xl text-xs font-bold cursor-pointer"
            style={{ backgroundColor: '#E2A72E', color: '#14201B' }}
          >
            Search
          </button>
        </form>

        <button
          type="button"
          onClick={handleLogout}
          className="min-h-[44px] px-4 rounded-xl text-xs font-bold border border-white/30 cursor-pointer"
        >
          Sign out
        </button>
      </header>

      <div className="flex-1 flex flex-col lg:flex-row">
        <aside
          className="lg:w-60 border-b lg:border-b-0 lg:border-r p-4 space-y-1.5"
          style={{ backgroundColor: '#FBF7F0', borderColor: '#DDD2BE' }}
        >
          {(
            [
              ['home', 'Home', null],
              ['merchants', 'Merchants', merchants.length],
              ['kyc', 'Onboarding & KYC', kycQueue.length],
              ['developers', 'Developers & Partners', devData?.goLiveRequests.length ?? 0],
              ['transactions', 'Transactions', null],
              ['finance', 'Finance', null],
              ['risk', 'Risk & Compliance', null],
              ['wallets', 'Wallets & Susu', null],
              ['providers', 'Providers & System', null],
              ['step9', 'Comms, Pricing & Settings', null],
              ['customer360', 'Customer 360', null],
              ['step11', 'Regulatory & Health', null],
            ] as const
          )
            .filter(([id]) => roles.length === 0 || canAccessControlTab(roles, id))
            .map(([id, label, badge]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className="w-full min-h-[44px] px-3 rounded-xl text-sm font-semibold flex items-center justify-between cursor-pointer"
              style={{
                backgroundColor: tab === id ? '#0F3D2E' : 'transparent',
                color: tab === id ? '#F3EBDD' : '#14201B',
              }}
            >
              <span>{label}</span>
              {badge !== null && (
                <span className="text-xs px-2 py-0.5 rounded-full bg-black/10">{badge}</span>
              )}
            </button>
          ))}
          {roles.includes('super_admin') && (
            <Link
              href="/control/settings/staff"
              className="w-full min-h-[44px] px-3 rounded-xl text-sm font-semibold flex items-center justify-between"
              style={{ color: '#14201B' }}
            >
              <span>Staff &amp; roles</span>
            </Link>
          )}
        </aside>

        <main className="flex-1 p-4 sm:p-6 space-y-5">
          {notice && (
            <div className="p-3 rounded-xl text-sm font-medium bg-[#0F3D2E]/10 text-[#0F3D2E]">{notice}</div>
          )}
          {error && (
            <div role="alert" className="p-3 rounded-xl text-sm font-medium bg-[#B4442B]/10 text-[#B4442B]">
              {error}
            </div>
          )}

          {searchRes && (
            <SikaCard>
              <div className="flex items-center justify-between">
                <h2 className="font-bold">Search results for &ldquo;{searchQ}&rdquo;</h2>
                <button type="button" onClick={() => setSearchRes(null)} className="text-xs underline">
                  Clear
                </button>
              </div>
              <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div>
                  <p className="font-bold mb-1">Payments ({searchRes.payments.length})</p>
                  {searchRes.payments.map((p) => (
                    <p key={p.reference} className="py-1 border-b" style={{ borderColor: '#F0E7D8' }}>
                      {p.reference} · <MoneyText minor={p.amount_minor} /> · {p.status}
                    </p>
                  ))}
                </div>
                <div>
                  <p className="font-bold mb-1">Organizations ({searchRes.organizations.length})</p>
                  {searchRes.organizations.map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() => openMerchant(o.id)}
                      className="block text-left py-1 underline"
                    >
                      {o.display_name} ({o.public_id})
                    </button>
                  ))}
                </div>
                <div>
                  <p className="font-bold mb-1">Users &amp; Customers ({searchRes.users.length + (searchRes.customers?.length ?? 0)})</p>
                  {(searchRes.customers ?? []).map((c) => (
                    <button
                      key={c.phone_e164}
                      type="button"
                      onClick={() => {
                        setCustomer360Phone(c.phone_e164);
                        setTab('customer360');
                        setSearchRes(null);
                      }}
                      className="block text-left py-1 underline font-semibold text-[#0F3D2E]"
                    >
                      Customer {c.masked_phone} ({c.payment_count} payments)
                    </button>
                  ))}
                  {searchRes.users.map((u) => (
                    <p key={u.id} className="py-1 border-b" style={{ borderColor: '#F0E7D8' }}>
                      {u.full_name} · {u.phone_e164 ?? u.email}
                    </p>
                  ))}
                </div>
              </div>
            </SikaCard>
          )}

          {tab === 'home' && home && (
            <div className="space-y-5">
              {home.needsAttention.active_super_admins === 1 && (
                <div className="p-3 rounded-xl border text-sm flex flex-wrap items-center justify-between gap-2 bg-[#E2A72E]/20" style={{ borderColor: '#E2A72E' }}>
                  <span>
                    <strong>Only one super admin</strong> — add a second for safety
                  </span>
                  {roles.includes('super_admin') && (
                    <Link href="/control/settings/staff" className="underline font-bold">
                      Add second super admin
                    </Link>
                  )}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h1 className="text-2xl font-bold">Command Centre</h1>
                <div className="flex gap-2">
                  {([7, 30, 90] as const).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setDays(d)}
                      className="min-h-[44px] px-3 rounded-xl text-xs font-semibold border cursor-pointer"
                      style={{
                        backgroundColor: days === d ? '#0F3D2E' : '#FBF7F0',
                        color: days === d ? '#F3EBDD' : '#14201B',
                        borderColor: '#DDD2BE',
                      }}
                    >
                      {d} days
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <SikaCard>
                  <p className="text-xs font-semibold uppercase opacity-70">Total GMV</p>
                  <p className="text-xl font-bold mt-1"><MoneyText minor={home.headline.gmvMinor} /></p>
                </SikaCard>
                <SikaCard>
                  <p className="text-xs font-semibold uppercase opacity-70">Sika Revenue</p>
                  <p className="text-xl font-bold mt-1"><MoneyText minor={home.headline.revenueMinor} /></p>
                </SikaCard>
                <SikaCard>
                  <p className="text-xs font-semibold uppercase opacity-70">Payments / Success</p>
                  <p className="text-xl font-bold mt-1">
                    {home.headline.paymentCount} ({home.headline.successRatePct}%)
                  </p>
                </SikaCard>
                <SikaCard>
                  <p className="text-xs font-semibold uppercase opacity-70">Customer Funds Held</p>
                  <p className="text-xl font-bold mt-1">
                    <MoneyText minor={home.headline.customerFundsHeldMinor} />
                  </p>
                </SikaCard>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-6 gap-2 text-xs">
                <SikaCard>
                  <p className="opacity-70">KYC waiting</p>
                  <p className="text-lg font-bold">{home.needsAttention.kyc_waiting}</p>
                </SikaCard>
                <SikaCard>
                  <p className="opacity-70">Fraud open</p>
                  <p className="text-lg font-bold">{home.needsAttention.fraud_open}</p>
                </SikaCard>
                <SikaCard>
                  <p className="opacity-70">Payouts pending</p>
                  <p className="text-lg font-bold">{home.needsAttention.payouts_pending}</p>
                </SikaCard>
                <SikaCard>
                  <p className="opacity-70">Recon exceptions</p>
                  <p className="text-lg font-bold">{home.needsAttention.recon_exceptions}</p>
                </SikaCard>
                <SikaCard>
                  <p className="opacity-70">Failed webhooks</p>
                  <p className="text-lg font-bold">{home.needsAttention.failed_webhooks}</p>
                </SikaCard>
                <SikaCard>
                  <p className="opacity-70">Pool check</p>
                  <p className="text-lg font-bold" style={{ color: home.needsAttention.pool_balanced ? '#0F3D2E' : '#B4442B' }}>
                    {home.needsAttention.pool_balanced ? 'Balanced' : 'Frozen'}
                  </p>
                </SikaCard>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <SikaCard>
                  <h2 className="font-bold mb-2">Money in vs money out</h2>
                  <div className="h-56 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={home.charts.moneyInOut.map((d) => ({
                          day: d.day.slice(5),
                          moneyIn: Number(BigInt(d.money_in_minor)) / 100,
                          moneyOut: Number(BigInt(d.money_out_minor)) / 100,
                        }))}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#E5DAC6" />
                        <XAxis dataKey="day" tick={SIKA_CHART_THEME.axisTick} />
                        <YAxis tick={SIKA_CHART_THEME.axisTick} />
                        <Tooltip formatter={(v) => formatMinor(Math.round(Number(v) * 100))} />
                        <Bar dataKey="moneyIn" name="Money in" fill="#0F3D2E" />
                        <Bar dataKey="moneyOut" name="Money out" fill="#D55E00" />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </SikaCard>

                <SikaCard>
                  <h2 className="font-bold mb-2">Payment mix by network</h2>
                  {home.charts.networkMix.length === 0 ? (
                    <p className="text-sm opacity-70 py-10 text-center">No live payments in this period yet.</p>
                  ) : (
                    <div className="h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie
                            data={home.charts.networkMix.map((n) => ({
                              name: n.bucket,
                              value: n.count,
                            }))}
                            dataKey="value"
                            nameKey="name"
                            innerRadius={45}
                            outerRadius={80}
                          >
                            {home.charts.networkMix.map((n, i) => (
                              <Cell key={n.bucket} fill={PIE_COLORS[i % PIE_COLORS.length]!} />
                            ))}
                          </Pie>
                          <Tooltip />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                </SikaCard>
              </div>

              <SikaCard>
                <h2 className="font-bold mb-2">Provider Health</h2>
                <div className="flex flex-wrap gap-2">
                  {home.providers.map((p) => (
                    <span
                      key={p.id}
                      className="text-xs px-3 py-1.5 rounded-full border font-semibold"
                      style={{ borderColor: '#DDD2BE', backgroundColor: '#FBF7F0' }}
                    >
                      {p.name}: {p.circuit_state}
                    </span>
                  ))}
                </div>
              </SikaCard>
            </div>
          )}

          {tab === 'merchants' && (
            <div className="space-y-4">
              <h1 className="text-2xl font-bold">Merchants &amp; Partners</h1>
              <SikaCard>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead>
                      <tr className="border-b" style={{ borderColor: '#DDD2BE' }}>
                        <th className="py-2 pr-3">MID</th>
                        <th className="py-2 pr-3">Name</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2 pr-3">KYC</th>
                        <th className="py-2 pr-3">Devs</th>
                        <th className="py-2">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {merchants.map((m) => (
                        <tr key={m.id} className="border-b" style={{ borderColor: '#F0E7D8' }}>
                          <td className="py-2 pr-3 font-mono">{m.public_id}</td>
                          <td className="py-2 pr-3 font-semibold">{m.display_name}</td>
                          <td className="py-2 pr-3">{m.status}</td>
                          <td className="py-2 pr-3">{m.kyc_status ?? 'not_started'}</td>
                          <td className="py-2 pr-3">{m.developer_count}</td>
                          <td className="py-2">
                            <button
                              type="button"
                              onClick={() => openMerchant(m.id)}
                              className="underline font-semibold cursor-pointer"
                            >
                              Inspect
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </SikaCard>

              {selectedMerchant && (
                <SikaCard>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-lg font-bold">
                        {selectedMerchant.organization.display_name} ({selectedMerchant.organization.public_id})
                      </h2>
                      <p className="text-xs opacity-75">
                        Status: {selectedMerchant.organization.status} · KYC:{' '}
                        {selectedMerchant.businessProfile?.kyc_status ?? 'not_started'}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <SikaButton
                        type="button"
                        onClick={() => decideOrgKyc(selectedMerchant.organization.id, 'approved')}
                      >
                        Approve Go-Live
                      </SikaButton>
                      <button
                        type="button"
                        onClick={() => decideOrgKyc(selectedMerchant.organization.id, 'rejected')}
                        className="min-h-[44px] px-3 rounded-xl border text-xs font-bold text-[#B4442B] cursor-pointer"
                        style={{ borderColor: '#B4442B' }}
                      >
                        Reject KYC
                      </button>
                    </div>
                  </div>

                  <div className="mt-4 space-y-2">
                    <h3 className="text-sm font-bold">Documents ({selectedMerchant.documents.length})</h3>
                    {selectedMerchant.documents.map((d) => (
                      <div key={d.id} className="p-3 rounded-xl border bg-white/70 flex flex-wrap items-center justify-between gap-2 text-xs" style={{ borderColor: '#E5DAC6' }}>
                        <div>
                          <span className="font-bold">{d.doc_type}</span> · Status: {d.status}
                          {d.rejection_reason && <span className="text-[#B4442B]"> · {d.rejection_reason}</span>}
                        </div>
                        <div className="flex gap-2">
                          <button type="button" onClick={() => decideDoc(d.id, 'approved')} className="underline font-semibold text-[#0F3D2E]">
                            Approve
                          </button>
                          <button type="button" onClick={() => decideDoc(d.id, 'rejected')} className="underline font-semibold text-[#B4442B]">
                            Reject
                          </button>
                          <button type="button" onClick={() => decideDoc(d.id, 'request_more')} className="underline font-semibold text-[#23305C]">
                            Request more
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </SikaCard>
              )}
            </div>
          )}

          {tab === 'kyc' && (
            <div className="space-y-4">
              <h1 className="text-2xl font-bold">Onboarding &amp; KYC Queue</h1>
              <SikaCard>
                {kycQueue.length === 0 ? (
                  <p className="text-sm opacity-70">No businesses currently waiting in KYC review.</p>
                ) : (
                  <div className="space-y-3">
                    {kycQueue.map((k) => (
                      <div key={k.id} className="p-3 rounded-xl border bg-white/70 flex flex-wrap items-center justify-between gap-3" style={{ borderColor: '#E5DAC6' }}>
                        <div>
                          <p className="font-bold text-sm">
                            {k.display_name} ({k.public_id})
                          </p>
                          <p className="text-xs opacity-75">
                            {k.business_tier} · {k.business_type}
                            {k.name_match_flagged && ' · ⚠ Name mismatch'}
                            {k.duplicate_flagged && ' · ⚠ Duplicate detected'}
                          </p>
                          {k.flag_notes && <p className="text-xs text-[#B4442B]">{k.flag_notes}</p>}
                        </div>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => openMerchant(k.id)}
                            className="min-h-[44px] px-3 rounded-xl border text-xs font-semibold cursor-pointer"
                            style={{ borderColor: '#DDD2BE' }}
                          >
                            Review docs
                          </button>
                          <SikaButton type="button" onClick={() => decideOrgKyc(k.id, 'approved')}>
                            Approve
                          </SikaButton>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </SikaCard>
            </div>
          )}

          {tab === 'developers' && devData && (
            <div className="space-y-4">
              <h1 className="text-2xl font-bold">Developers &amp; Partners</h1>
              <SikaCard>
                <h2 className="text-lg font-bold mb-2">Developer Go-Live Requests</h2>
                {devData.goLiveRequests.length === 0 ? (
                  <p className="text-sm opacity-70">No developer go-live requests yet.</p>
                ) : (
                  <div className="space-y-2">
                    {devData.goLiveRequests.map((r) => (
                      <div key={r.id} className="p-3 rounded-xl border bg-white/70 flex flex-wrap items-center justify-between gap-2 text-xs" style={{ borderColor: '#E5DAC6' }}>
                        <div>
                          <p className="font-bold">
                            {r.developer_name} → {r.merchant_name} ({r.merchant_public_id})
                          </p>
                          <p className="opacity-75">
                            Link: {r.status} · Business: {r.merchant_status} · KYC: {r.merchant_kyc_status ?? 'not_started'}
                          </p>
                        </div>
                        <div className="flex gap-2">
                          <SikaButton type="button" onClick={() => decideTechLink(r.id, 'active')}>
                            Approve Tech Check
                          </SikaButton>
                          <button
                            type="button"
                            onClick={() => decideTechLink(r.id, 'revoked')}
                            className="min-h-[44px] px-3 rounded-xl border text-xs font-bold text-[#B4442B] cursor-pointer"
                            style={{ borderColor: '#B4442B' }}
                          >
                            Revoke
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </SikaCard>

              <SikaCard>
                <h2 className="text-lg font-bold mb-2">Partner Applications ({devData.partners.length})</h2>
                {devData.partners.map((p) => (
                  <div key={p.id} className="p-3 rounded-xl border bg-white/70 flex items-center justify-between text-xs mb-2" style={{ borderColor: '#E5DAC6' }}>
                    <span>
                      <strong>{p.display_name}</strong> ({p.public_id}) · {p.status} · Sub-merchants: {p.submerchant_count}
                    </span>
                    <SikaButton type="button" onClick={() => decideOrgKyc(p.id, 'approved')}>
                      Approve Partner
                    </SikaButton>
                  </div>
                ))}
              </SikaCard>
            </div>
          )}

          {tab === 'transactions' && <ControlTransactionsPanel platformRole={role} />}
          {tab === 'finance' && <ControlFinancePanel />}
          {tab === 'risk' && <ControlRiskPanel />}
          {tab === 'wallets' && <ControlWalletsSusuPanel platformRole={role} />}
          {tab === 'providers' && <ControlProvidersSystemPanel />}
          {tab === 'step9' && <ControlStep9Panel platformRole={role} />}
          {tab === 'customer360' && <ControlCustomer360Panel initialPhone={customer360Phone} />}
          {tab === 'step11' && <ControlRegulatoryStatusHealthPanel />}
        </main>
      </div>
    </div>
  );
}
