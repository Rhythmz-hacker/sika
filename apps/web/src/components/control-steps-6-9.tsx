'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { MoneyText, SikaButton, SikaCard } from '@sika/ui';
import { bffFetch } from '@/lib/browser-api';

export function ControlRiskPanel() {
  const [data, setData] = useState<{
    reviewCases: Array<{ id: string; entity_type: string; score: number; status: string; notes: string | null }>;
    riskRules: Array<{ id: string; code: string; description: string; weight: number; active: boolean }>;
    blocklist: Array<{ id: string; kind: string; value_hash: string; reason: string }>;
    amlCases: Array<{ id: string; case_type: string; summary: string; status: string }>;
    privacyRequests: Array<{ id: string; full_name: string; request_type: string; status: string }>;
    monitoring: { locked_pin_users: number; locked_login_users: number; open_review_cases: number };
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blKind, setBlKind] = useState('phone');
  const [blHash, setBlHash] = useState('');
  const [blReason, setBlReason] = useState('');

  async function load() {
    const res = await bffFetch<NonNullable<typeof data>>('/api/proxy/control/risk');
    if (res.ok) setData(res.data);
    else setError((res.data as { message?: string })?.message ?? 'Access denied or failed to load');
  }

  useEffect(() => {
    void load();
  }, []);

  async function decideCase(id: string, decision: 'approved' | 'rejected') {
    setError(null);
    const res = await bffFetch(`/api/proxy/control/risk/cases/${id}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision, reason: `Control ${decision}` }),
    });
    if (res.ok) {
      setNotice(`Review case ${decision}`);
      void load();
    } else setError((res.data as { message?: string })?.message ?? 'Failed');
  }

  async function addBlocklist(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const res = await bffFetch('/api/proxy/control/risk/blocklist', {
      method: 'POST',
      body: JSON.stringify({ kind: blKind, valueHash: blHash, reason: blReason }),
    });
    if (res.ok) {
      setBlHash('');
      setBlReason('');
      setNotice('Blocklist entry added');
      void load();
    } else setError((res.data as { message?: string })?.message ?? 'Failed');
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Risk &amp; Compliance</h1>
      {notice && <div className="p-3 rounded-xl text-sm bg-[#0F3D2E]/10 text-[#0F3D2E]">{notice}</div>}
      {error && <div role="alert" className="p-3 rounded-xl text-sm bg-[#B4442B]/10 text-[#B4442B]">{error}</div>}
      {data && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <SikaCard><p className="text-xs opacity-70">Open Fraud Cases</p><p className="text-2xl font-bold">{data.monitoring.open_review_cases}</p></SikaCard>
            <SikaCard><p className="text-xs opacity-70">Locked PIN Users</p><p className="text-2xl font-bold">{data.monitoring.locked_pin_users}</p></SikaCard>
            <SikaCard><p className="text-xs opacity-70">Locked Login Users</p><p className="text-2xl font-bold">{data.monitoring.locked_login_users}</p></SikaCard>
          </div>
          <SikaCard>
            <h2 className="text-lg font-bold mb-2">Fraud Review Queue ({data.reviewCases.length})</h2>
            <div className="space-y-2">
              {data.reviewCases.map((c) => (
                <div key={c.id} className="p-3 rounded-xl border bg-white/70 flex flex-wrap items-center justify-between gap-2 text-xs" style={{ borderColor: '#E5DAC6' }}>
                  <span><strong>{c.entity_type}</strong> · score {c.score} · {c.status}</span>
                  {c.status === 'open' && (
                    <div className="flex gap-2">
                      <SikaButton type="button" onClick={() => decideCase(c.id, 'approved')}>Approve</SikaButton>
                      <button type="button" onClick={() => decideCase(c.id, 'rejected')} className="min-h-[44px] px-3 rounded-xl border text-xs font-bold text-[#B4442B] cursor-pointer" style={{ borderColor: '#B4442B' }}>Block</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </SikaCard>
          <SikaCard>
            <h2 className="text-lg font-bold mb-2">Blocklist ({data.blocklist.length})</h2>
            <form onSubmit={addBlocklist} className="flex flex-wrap gap-2 mb-3">
              <select aria-label="Blocklist kind" value={blKind} onChange={(e) => setBlKind(e.target.value)} className="min-h-[44px] px-3 rounded-xl border bg-white text-xs" style={{ borderColor: '#DDD2BE' }}>
                <option value="phone">phone</option>
                <option value="device">device</option>
                <option value="ip">ip</option>
              </select>
              <input placeholder="Value hash" value={blHash} onChange={(e) => setBlHash(e.target.value)} className="min-h-[44px] px-3 rounded-xl border bg-white text-xs" style={{ borderColor: '#DDD2BE' }} required />
              <input placeholder="Reason" value={blReason} onChange={(e) => setBlReason(e.target.value)} className="min-h-[44px] px-3 rounded-xl border bg-white text-xs" style={{ borderColor: '#DDD2BE' }} required />
              <SikaButton type="submit">Add</SikaButton>
            </form>
            {data.blocklist.map((b) => (
              <p key={b.id} className="text-xs py-1 border-b" style={{ borderColor: '#F0E7D8' }}>{b.kind}: {b.value_hash} — {b.reason}</p>
            ))}
          </SikaCard>
          <SikaCard>
            <h2 className="text-lg font-bold mb-2">AML Cases ({data.amlCases.length}) &amp; Privacy Requests ({data.privacyRequests.length})</h2>
            {data.amlCases.map((a) => <p key={a.id} className="text-xs py-1">{a.case_type} ({a.status}): {a.summary}</p>)}
            {data.privacyRequests.map((p) => <p key={p.id} className="text-xs py-1">{p.full_name} · {p.request_type} · {p.status}</p>)}
          </SikaCard>
        </>
      )}
    </div>
  );
}

export function ControlWalletsSusuPanel({ platformRole }: { platformRole?: string }) {
  const [users, setUsers] = useState<Array<{ user_id: string; full_name: string; phone_e164: string | null; sika_tag: string | null; kyc_tier: string; status: string; balance_minor: string }>>([]);
  const [susu, setSusu] = useState<{ groups: Array<{ id: string; name: string; contribution_minor: string; frequency: string; status: string; member_count: number; owed_count: number }> } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const [uRes, sRes] = await Promise.all([
      bffFetch<typeof users>('/api/proxy/control/wallet-users'),
      bffFetch<NonNullable<typeof susu>>('/api/proxy/control/susu'),
    ]);
    if (uRes.ok) setUsers(uRes.data);
    if (sRes.ok) setSusu(sRes.data);
  }

  useEffect(() => {
    void load();
  }, []);

  async function actWallet(userId: string, action: 'freeze' | 'unfreeze') {
    setError(null);
    const res = await bffFetch(`/api/proxy/control/wallet-users/${userId}/action`, {
      method: 'POST',
      body: JSON.stringify({ action, reason: `Control ${action}` }),
    });
    if (res.ok) {
      setNotice(`Wallet ${action} succeeded`);
      void load();
    } else setError((res.data as { message?: string })?.message ?? 'Action refused');
  }

  async function resetPin(userId: string) {
    setError(null);
    const res = await bffFetch(`/api/proxy/control/wallet-users/${userId}/reset-pin`, {
      method: 'POST',
      body: JSON.stringify({ reason: 'Control PIN reset' }),
    });
    if (res.ok) setNotice('PIN reset and sessions revoked');
    else setError((res.data as { message?: string })?.message ?? 'Refused');
  }

  async function toggleSusu(groupId: string, freeze: boolean) {
    setError(null);
    const res = await bffFetch(`/api/proxy/control/susu/${groupId}/freeze`, {
      method: 'POST',
      body: JSON.stringify({ freeze, reason: freeze ? 'Control freeze' : 'Control unfreeze' }),
    });
    if (res.ok) {
      setNotice(`Susu group ${freeze ? 'paused' : 'active'}`);
      void load();
    } else setError((res.data as { message?: string })?.message ?? 'Refused');
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Wallet Users &amp; Susu</h1>
      {notice && <div className="p-3 rounded-xl text-sm bg-[#0F3D2E]/10 text-[#0F3D2E]">{notice}</div>}
      {error && <div role="alert" className="p-3 rounded-xl text-sm bg-[#B4442B]/10 text-[#B4442B]">{error}</div>}
      <SikaCard>
        <h2 className="text-lg font-bold mb-2">Wallet Users ({users.length})</h2>
        <div className="space-y-2">
          {users.map((u) => (
            <div key={u.user_id} className="p-3 rounded-xl border bg-white/70 flex flex-wrap items-center justify-between gap-2 text-xs" style={{ borderColor: '#E5DAC6' }}>
              <span>
                <strong>{u.full_name}</strong> · {u.phone_e164 ?? '—'} · @{u.sika_tag ?? '—'} · {u.kyc_tier} · {u.status} · <MoneyText minor={u.balance_minor} />
              </span>
              <div className="flex gap-2">
                <button type="button" onClick={() => actWallet(u.user_id, u.status === 'frozen' ? 'unfreeze' : 'freeze')} className="min-h-[44px] px-3 rounded-xl border text-xs font-semibold cursor-pointer" style={{ borderColor: '#DDD2BE' }}>
                  {u.status === 'frozen' ? 'Unfreeze' : 'Freeze'}
                </button>
                {(platformRole === 'ops_admin' || platformRole === 'super_admin') && (
                  <button type="button" onClick={() => resetPin(u.user_id)} className="min-h-[44px] px-3 rounded-xl border text-xs font-semibold cursor-pointer" style={{ borderColor: '#DDD2BE' }}>
                    Reset PIN
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </SikaCard>
      <SikaCard>
        <h2 className="text-lg font-bold mb-2">Susu Groups ({susu?.groups.length ?? 0})</h2>
        <div className="space-y-2">
          {susu?.groups.map((g) => (
            <div key={g.id} className="p-3 rounded-xl border bg-white/70 flex flex-wrap items-center justify-between gap-2 text-xs" style={{ borderColor: '#E5DAC6' }}>
              <span><strong>{g.name}</strong> · <MoneyText minor={g.contribution_minor} /> {g.frequency} · {g.status} · Members: {g.member_count} · Owed: {g.owed_count}</span>
              <button type="button" onClick={() => toggleSusu(g.id, g.status !== 'cancelled')} className="min-h-[44px] px-3 rounded-xl border text-xs font-semibold cursor-pointer" style={{ borderColor: '#DDD2BE' }}>
                {g.status === 'cancelled' ? 'Unfreeze' : 'Freeze'}
              </button>
            </div>
          ))}
        </div>
      </SikaCard>
    </div>
  );
}

export function ControlProvidersSystemPanel() {
  const [prov, setProv] = useState<{
    providers: Array<{ id: string; code: string; name: string; active: boolean }>;
    routingRules: Array<{
      id: string;
      rail: string;
      livemode: boolean;
      provider_id: string;
      provider_code: string;
      priority: number;
      traffic_percent: number;
      active: boolean;
    }>;
    incidents: Array<{ id: string; provider_code: string; title: string; severity?: string; status: string }>;
    methodBreakers?: {
      states: Array<{
        provider_id: string;
        provider_code: string;
        provider_name: string;
        provider_active: boolean;
        rail: string;
        breakerState: 'closed' | 'open' | 'half_open';
        failureCount: number;
        cooldownUntil: number | null;
      }>;
      events: Array<{
        id: number;
        provider_code: string;
        rail: string;
        from_state: string;
        to_state: string;
        reason: string;
        failure_count: number;
        created_at: string;
      }>;
    };
  } | null>(null);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [editPriority, setEditPriority] = useState('10');
  const [editTraffic, setEditTraffic] = useState('100');
  const [editActive, setEditActive] = useState(true);
  const [editReason, setEditReason] = useState('Updated routing weights');
  const [sys, setSys] = useState<{
    services: { api: string; postgres: string; redis: string };
    worker?: { status: string; heartbeatAgeSeconds: number | null; lastHeartbeatAt: string | null };
    queues: { pending: number; gave_up: number };
  } | null>(null);
  const [healthDetails, setHealthDetails] = useState<{
    status: string;
    version: string;
    db: string;
    redis: string;
    migrations: string;
    email: { provider: string; configured: boolean; fromConfigured: boolean };
    worker: { status: string; heartbeatAgeSeconds: number | null; lastHeartbeatAt: string | null };
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const [pRes, sRes, hRes] = await Promise.all([
      bffFetch<NonNullable<typeof prov>>('/api/proxy/control/providers'),
      bffFetch<NonNullable<typeof sys>>('/api/proxy/control/system'),
      bffFetch<NonNullable<typeof healthDetails>>('/api/proxy/health/details'),
    ]);
    if (pRes.ok) setProv(pRes.data);
    else setError((pRes.data as { message?: string })?.message ?? 'Access denied');
    if (sRes.ok) setSys(sRes.data);
    if (hRes.ok) setHealthDetails(hRes.data);
  }

  useEffect(() => {
    void load();
  }, []);

  async function toggleBreaker(id: string, active: boolean) {
    setError(null);
    const res = await bffFetch(`/api/proxy/control/providers/${id}/breaker`, {
      method: 'POST',
      body: JSON.stringify({ active, reason: 'Control breaker override' }),
    });
    if (res.ok) {
      setNotice('Circuit breaker updated');
      void load();
    } else setError((res.data as { message?: string })?.message ?? 'Failed');
  }

  async function resetMethodBreaker(providerId: string, rail: string) {
    setError(null);
    const res = await bffFetch(`/api/proxy/control/providers/${providerId}/rails/${rail}/breaker/reset`, {
      method: 'POST',
      body: JSON.stringify({ reason: 'Manual reset from Sika Control' }),
    });
    if (res.ok) {
      setNotice(`Breaker reset for ${rail}`);
      void load();
    } else setError((res.data as { message?: string })?.message ?? 'Failed');
  }

  async function saveRoutingRule(ruleId: string) {
    setError(null);
    const res = await bffFetch(`/api/proxy/control/providers/routing-rules/${ruleId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        priority: Number(editPriority),
        trafficPercent: Number(editTraffic),
        active: editActive,
        reason: editReason || 'Updated routing rule',
      }),
    });
    if (res.ok) {
      setEditingRuleId(null);
      setNotice('Routing rule updated');
      void load();
    } else setError((res.data as { message?: string })?.message ?? 'Failed');
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Providers, Routing &amp; System Health</h1>
      {notice && <div className="p-3 rounded-xl text-sm bg-[#0F3D2E]/10 text-[#0F3D2E]">{notice}</div>}
      {error && <div role="alert" className="p-3 rounded-xl text-sm bg-[#B4442B]/10 text-[#B4442B]">{error}</div>}
      {(sys || healthDetails) && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <SikaCard>
            <p className="text-xs opacity-70">API</p>
            <p className="text-xl font-bold">{healthDetails?.status ?? sys?.services.api ?? '—'}</p>
            {healthDetails?.version && <p className="text-[11px] font-mono opacity-65">{healthDetails.version}</p>}
          </SikaCard>
          <SikaCard><p className="text-xs opacity-70">Postgres</p><p className="text-xl font-bold">{healthDetails?.db ?? sys?.services.postgres ?? '—'}</p></SikaCard>
          <SikaCard><p className="text-xs opacity-70">Redis</p><p className="text-xl font-bold">{healthDetails?.redis ?? sys?.services.redis ?? '—'}</p></SikaCard>
          <SikaCard><p className="text-xs opacity-70">Migrations</p><p className="text-xl font-bold">{healthDetails?.migrations ?? '—'}</p></SikaCard>
          <SikaCard>
            <p className="text-xs opacity-70">Worker Heartbeat</p>
            <p className="text-xl font-bold">{healthDetails?.worker.status ?? sys?.worker?.status ?? '—'}</p>
            <p className="text-[11px] opacity-65">
              {(healthDetails?.worker.heartbeatAgeSeconds ?? sys?.worker?.heartbeatAgeSeconds) != null
                ? `${healthDetails?.worker.heartbeatAgeSeconds ?? sys?.worker?.heartbeatAgeSeconds}s ago`
                : 'No heartbeat'}
            </p>
          </SikaCard>
          <SikaCard>
            <p className="text-xs opacity-70">Email / Webhooks</p>
            <p className="text-sm font-bold">{healthDetails?.email.provider ?? 'log'} ({healthDetails?.email.configured ? 'ready' : 'unconfigured'})</p>
            <p className="text-[11px] opacity-65">Pending webhooks: {sys?.queues.pending ?? 0}</p>
          </SikaCard>
        </div>
      )}
      {prov && (
        <>
          <SikaCard>
            <h2 className="text-lg font-bold mb-2">Providers &amp; Kill Switch</h2>
            <div className="space-y-2">
              {prov.providers.map((p) => (
                <div key={p.id} className="p-3 rounded-xl border bg-white/70 flex items-center justify-between text-xs" style={{ borderColor: '#E5DAC6' }}>
                  <span><strong>{p.name}</strong> ({p.code}) · {p.active ? 'healthy' : 'breaker open'}</span>
                  <button type="button" onClick={() => toggleBreaker(p.id, !p.active)} className="min-h-[44px] px-3 rounded-xl border text-xs font-semibold cursor-pointer" style={{ borderColor: '#DDD2BE' }}>
                    {p.active ? 'Open Breaker' : 'Close Breaker'}
                  </button>
                </div>
              ))}
            </div>
          </SikaCard>

          <SikaCard>
            <h2 className="text-lg font-bold mb-2">Per-Method Circuit Breakers</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left border-b" style={{ borderColor: '#E5DAC6' }}>
                    <th className="py-2 pr-3">Method</th>
                    <th className="py-2 pr-3">Provider</th>
                    <th className="py-2 pr-3">State</th>
                    <th className="py-2 pr-3">Failures</th>
                    <th className="py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {(prov.methodBreakers?.states ?? []).map((b) => (
                    <tr key={`${b.provider_id}-${b.rail}`} className="border-b" style={{ borderColor: '#F0E7D8' }}>
                      <td className="py-2 pr-3 font-mono">{b.rail}</td>
                      <td className="py-2 pr-3 font-semibold">{b.provider_code}</td>
                      <td className="py-2 pr-3">
                        <span
                          className="px-2 py-0.5 rounded-full font-semibold"
                          style={{
                            backgroundColor:
                              b.breakerState === 'closed'
                                ? 'rgba(15,61,46,0.12)'
                                : b.breakerState === 'half_open'
                                  ? 'rgba(226,167,46,0.2)'
                                  : 'rgba(180,68,43,0.15)',
                            color: b.breakerState === 'closed' ? '#0F3D2E' : b.breakerState === 'half_open' ? '#7A5400' : '#B4442B',
                          }}
                        >
                          {b.breakerState}
                        </span>
                      </td>
                      <td className="py-2 pr-3">{b.failureCount}</td>
                      <td className="py-2 text-right">
                        <button
                          type="button"
                          onClick={() => resetMethodBreaker(b.provider_id, b.rail)}
                          className="min-h-[36px] px-3 rounded-xl border text-xs font-semibold cursor-pointer"
                          style={{ borderColor: '#DDD2BE' }}
                        >
                          Reset
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {(prov.methodBreakers?.events ?? []).length > 0 && (
              <div className="mt-3 pt-3 border-t text-xs space-y-1" style={{ borderColor: '#E5DAC6' }}>
                <p className="font-semibold">Recent Breaker Transitions</p>
                {(prov.methodBreakers?.events ?? []).slice(0, 6).map((ev) => (
                  <p key={ev.id} className="opacity-80">
                    <span className="font-mono">{ev.provider_code}/{ev.rail}</span>: {ev.from_state} → <strong>{ev.to_state}</strong> ({ev.reason})
                  </p>
                ))}
              </div>
            )}
          </SikaCard>

          <SikaCard>
            <h2 className="text-lg font-bold mb-2">Routing Rules</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left border-b" style={{ borderColor: '#E5DAC6' }}>
                    <th className="py-2 pr-3">Method</th>
                    <th className="py-2 pr-3">Mode</th>
                    <th className="py-2 pr-3">Provider</th>
                    <th className="py-2 pr-3">Priority</th>
                    <th className="py-2 pr-3">Weight %</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 text-right">Edit</th>
                  </tr>
                </thead>
                <tbody>
                  {prov.routingRules.map((r) => (
                    <tr key={r.id} className="border-b" style={{ borderColor: '#F0E7D8' }}>
                      <td className="py-2 pr-3 font-mono">{r.rail}</td>
                      <td className="py-2 pr-3">{r.livemode ? 'live' : 'test'}</td>
                      <td className="py-2 pr-3 font-semibold">{r.provider_code}</td>
                      <td className="py-2 pr-3">
                        {editingRuleId === r.id ? (
                          <input
                            type="number"
                            aria-label="Priority"
                            value={editPriority}
                            onChange={(e) => setEditPriority(e.target.value)}
                            className="w-16 px-2 py-1 rounded border bg-white"
                          />
                        ) : (
                          r.priority
                        )}
                      </td>
                      <td className="py-2 pr-3">
                        {editingRuleId === r.id ? (
                          <input
                            type="number"
                            aria-label="Traffic percent"
                            value={editTraffic}
                            onChange={(e) => setEditTraffic(e.target.value)}
                            className="w-16 px-2 py-1 rounded border bg-white"
                          />
                        ) : (
                          `${r.traffic_percent}%`
                        )}
                      </td>
                      <td className="py-2 pr-3">
                        {editingRuleId === r.id ? (
                          <label className="inline-flex items-center gap-1">
                            <input type="checkbox" checked={editActive} onChange={(e) => setEditActive(e.target.checked)} />
                            Active
                          </label>
                        ) : (
                          r.active ? 'active' : 'disabled'
                        )}
                      </td>
                      <td className="py-2 text-right">
                        {editingRuleId === r.id ? (
                          <div className="inline-flex items-center gap-1">
                            <input
                              type="text"
                              aria-label="Reason"
                              value={editReason}
                              onChange={(e) => setEditReason(e.target.value)}
                              className="w-32 px-2 py-1 rounded border bg-white"
                              placeholder="Reason"
                            />
                            <button
                              type="button"
                              onClick={() => saveRoutingRule(r.id)}
                              className="min-h-[36px] px-2.5 rounded-xl bg-[#0F3D2E] text-white font-semibold cursor-pointer"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingRuleId(null)}
                              className="min-h-[36px] px-2.5 rounded-xl border cursor-pointer"
                              style={{ borderColor: '#DDD2BE' }}
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingRuleId(r.id);
                              setEditPriority(String(r.priority));
                              setEditTraffic(String(r.traffic_percent));
                              setEditActive(r.active);
                              setEditReason('Updated routing weights');
                            }}
                            className="min-h-[36px] px-3 rounded-xl border font-semibold cursor-pointer"
                            style={{ borderColor: '#DDD2BE' }}
                          >
                            Edit
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </SikaCard>

          {prov.incidents.length > 0 && (
            <SikaCard>
              <h2 className="text-lg font-bold mb-2">Provider Alerts &amp; Incidents</h2>
              <div className="space-y-1.5 text-xs">
                {prov.incidents.slice(0, 8).map((inc) => (
                  <div key={inc.id} className="p-2 rounded-lg border flex items-center justify-between" style={{ borderColor: '#E5DAC6' }}>
                    <span><strong>{inc.provider_code}</strong>: {inc.title}</span>
                    <span className="font-mono uppercase">{inc.status}</span>
                  </div>
                ))}
              </div>
            </SikaCard>
          )}
        </>
      )}
    </div>
  );
}

export function ControlStep9Panel({ platformRole }: { platformRole?: string }) {
  const [comms, setComms] = useState<{
    announcements: Array<{ id: string; title: string; body: string; audience: string }>;
    notifications: Array<{
      id: string;
      channel: string;
      destination: string;
      template: string;
      subject: string | null;
      status: string;
      attempts: number;
      error: string | null;
      mailbox_only: boolean;
      created_at: string;
      sent_at: string | null;
    }>;
    bounces: Array<{ id: string; email: string; reason: string; provider: string; bounced_at: string }>;
    failedCount: number;
    testMailboxEnabled: boolean;
    testMailbox: Array<{
      id: string;
      destination: string;
      template: string;
      subject: string | null;
      html_body: string | null;
      text_body: string | null;
      status: string;
      created_at: string;
    }>;
    templatePreviews: Array<{
      key: string;
      isSecurity: boolean;
      subject: string;
      html: string;
      text: string;
    }>;
  } | null>(null);
  const [selectedPreview, setSelectedPreview] = useState<string>('verify_email');
  const [selectedMailboxId, setSelectedMailboxId] = useState<string | null>(null);
  const [commsSubTab, setCommsSubTab] = useState<'log' | 'mailbox' | 'previews'>('log');
  const [reports, setReports] = useState<{ daily: Array<{ day: string; total_count: number; succeeded_minor: string; fee_minor: string }> } | null>(null);
  const [pricing, setPricing] = useState<{ rules: Array<{ id: string; rail: string; percent_bps: number; fixed_minor: string }> } | null>(null);
  const [settings, setSettings] = useState<{
    staff: Array<{ id: string; full_name: string; email: string; platform_role: string }>;
    flagRequests: Array<{ id: string; flag_key: string; target_value: boolean; status: string; requester_name: string; requested_by: string }>;
    auditLogs: Array<{ id: number; action: string; entity_type: string; created_at: string }>;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const [cRes, rRes, pRes, sRes] = await Promise.all([
      bffFetch<NonNullable<typeof comms>>('/api/proxy/control/communications'),
      bffFetch<NonNullable<typeof reports>>('/api/proxy/control/reports'),
      bffFetch<NonNullable<typeof pricing>>('/api/proxy/control/pricing'),
      bffFetch<NonNullable<typeof settings>>('/api/proxy/control/settings'),
    ]);
    if (cRes.ok) setComms(cRes.data);
    if (rRes.ok) setReports(rRes.data);
    if (pRes.ok) setPricing(pRes.data);
    if (sRes.ok) setSettings(sRes.data);
  }

  useEffect(() => {
    void load();
  }, []);

  async function resendEmail(id: string) {
    const reason = window.prompt('Reason for resending this email:') ?? '';
    if (!reason.trim()) return;
    setError(null);
    const res = await bffFetch(`/api/proxy/control/communications/notifications/${id}/resend`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason.trim() }),
    });
    if (res.ok) {
      setNotice('Notification re-queued for delivery');
      void load();
    } else setError((res.data as { message?: string })?.message ?? 'Refused');
  }

  async function decideFlag(id: string, decision: 'approved' | 'rejected') {
    setError(null);
    const res = await bffFetch(`/api/proxy/control/settings/feature-flags/${id}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision, reason: `Control ${decision}` }),
    });
    if (res.ok) {
      setNotice(`Feature flag ${decision}`);
      void load();
    } else setError((res.data as { message?: string })?.message ?? 'Refused');
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Comms, Reports, Pricing &amp; Settings</h1>
      {notice && <div className="p-3 rounded-xl text-sm bg-[#0F3D2E]/10 text-[#0F3D2E]">{notice}</div>}
      {error && <div role="alert" className="p-3 rounded-xl text-sm bg-[#B4442B]/10 text-[#B4442B]">{error}</div>}
      {reports && (
        <SikaCard>
          <h2 className="text-lg font-bold mb-2">Daily Reports</h2>
          {reports.daily.slice(0, 7).map((d) => (
            <p key={d.day} className="text-xs py-1 border-b" style={{ borderColor: '#F0E7D8' }}>
              {d.day}: {d.total_count} txns · Volume <MoneyText minor={d.succeeded_minor} /> · Fees <MoneyText minor={d.fee_minor} />
            </p>
          ))}
        </SikaCard>
      )}
      {pricing && (
        <SikaCard>
          <h2 className="text-lg font-bold mb-2">Pricing Rules ({pricing.rules.length})</h2>
          {pricing.rules.map((r) => (
            <p key={r.id} className="text-xs py-1 border-b" style={{ borderColor: '#F0E7D8' }}>
              {r.rail ?? 'default'}: {r.percent_bps} bps + <MoneyText minor={r.fixed_minor} />
            </p>
          ))}
        </SikaCard>
      )}
      {comms && (
        <SikaCard className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold">
              Communications · Email &amp; Test Mailbox
              {comms.failedCount > 0 && (
                <span className="ml-2 px-2 py-0.5 rounded-full text-xs bg-[#B4442B]/15 text-[#B4442B]">
                  {comms.failedCount} failed
                </span>
              )}
            </h2>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setCommsSubTab('log')}
                className="min-h-[44px] px-3 rounded-xl border text-xs font-semibold cursor-pointer"
                style={{
                  borderColor: '#DDD2BE',
                  backgroundColor: commsSubTab === 'log' ? '#0F3D2E' : 'transparent',
                  color: commsSubTab === 'log' ? '#FFFFFF' : '#14201B',
                }}
              >
                Email log ({comms.notifications.length})
              </button>
              {comms.testMailboxEnabled && (
                <button
                  type="button"
                  onClick={() => setCommsSubTab('mailbox')}
                  className="min-h-[44px] px-3 rounded-xl border text-xs font-semibold cursor-pointer"
                  style={{
                    borderColor: '#DDD2BE',
                    backgroundColor: commsSubTab === 'mailbox' ? '#0F3D2E' : 'transparent',
                    color: commsSubTab === 'mailbox' ? '#FFFFFF' : '#14201B',
                  }}
                >
                  Test mailbox ({comms.testMailbox.length})
                </button>
              )}
              <button
                type="button"
                onClick={() => setCommsSubTab('previews')}
                className="min-h-[44px] px-3 rounded-xl border text-xs font-semibold cursor-pointer"
                style={{
                  borderColor: '#DDD2BE',
                  backgroundColor: commsSubTab === 'previews' ? '#0F3D2E' : 'transparent',
                  color: commsSubTab === 'previews' ? '#FFFFFF' : '#14201B',
                }}
              >
                Template previews ({comms.templatePreviews.length})
              </button>
            </div>
          </div>

          {commsSubTab === 'log' && (
            <div className="space-y-2">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead>
                    <tr className="border-b" style={{ borderColor: '#E5DAC6' }}>
                      <th className="py-2 pr-2">To</th>
                      <th className="py-2 pr-2">Template</th>
                      <th className="py-2 pr-2">Status</th>
                      <th className="py-2 pr-2">Retries</th>
                      <th className="py-2 pr-2">Time</th>
                      <th className="py-2">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {comms.notifications.slice(0, 30).map((n) => (
                      <tr key={n.id} className="border-b" style={{ borderColor: '#F0E7D8' }}>
                        <td className="py-2 pr-2 font-mono">{n.destination}</td>
                        <td className="py-2 pr-2">{n.template}</td>
                        <td className="py-2 pr-2">
                          <span className="font-semibold">{n.status}</span>
                          {n.mailbox_only && <span className="ml-1 opacity-65">(mailbox)</span>}
                          {n.error && <p className="text-[11px] text-[#B4442B]">{n.error}</p>}
                        </td>
                        <td className="py-2 pr-2">{n.attempts}</td>
                        <td className="py-2 pr-2">{new Date(n.created_at).toLocaleString()}</td>
                        <td className="py-2">
                          {n.channel === 'email' &&
                            ['support', 'ops_admin', 'super_admin'].includes(platformRole ?? '') && (
                              <button
                                type="button"
                                onClick={() => resendEmail(n.id)}
                                className="min-h-[44px] px-3 rounded-xl border text-xs font-semibold cursor-pointer"
                                style={{ borderColor: '#DDD2BE' }}
                              >
                                Resend
                              </button>
                            )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {comms.bounces.length > 0 && (
                <div className="pt-2 border-t" style={{ borderColor: '#E5DAC6' }}>
                  <p className="text-xs font-bold mb-1">Undeliverable / Bounced ({comms.bounces.length})</p>
                  {comms.bounces.map((b) => (
                    <p key={b.id} className="text-xs text-[#B4442B]">
                      {b.email} · {b.reason} ({b.provider})
                    </p>
                  ))}
                </div>
              )}
            </div>
          )}

          {commsSubTab === 'mailbox' && comms.testMailboxEnabled && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <div className="space-y-2 max-h-96 overflow-y-auto">
                {comms.testMailbox.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSelectedMailboxId(m.id)}
                    className="w-full text-left p-3 rounded-xl border bg-white/80 cursor-pointer"
                    style={{
                      borderColor: selectedMailboxId === m.id ? '#0F3D2E' : '#E5DAC6',
                    }}
                  >
                    <p className="text-xs font-bold">{m.subject ?? m.template}</p>
                    <p className="text-[11px] opacity-75">
                      To: {m.destination} · {m.template} · {m.status}
                    </p>
                  </button>
                ))}
                {comms.testMailbox.length === 0 && (
                  <p className="text-xs opacity-70">No emails in the test mailbox yet.</p>
                )}
              </div>
              <div className="p-3 rounded-xl border bg-white" style={{ borderColor: '#E5DAC6' }}>
                {(() => {
                  const active =
                    comms.testMailbox.find((m) => m.id === selectedMailboxId) ?? comms.testMailbox[0];
                  if (!active) return <p className="text-xs opacity-70">Select an email to inspect.</p>;
                  return (
                    <div className="space-y-2">
                      <p className="text-xs font-bold">{active.subject ?? active.template}</p>
                      <p className="text-[11px] opacity-75">To: {active.destination}</p>
                      {active.html_body ? (
                        <iframe
                          title={`Email preview ${active.id}`}
                          srcDoc={active.html_body}
                          className="w-full h-80 rounded-lg border"
                          style={{ borderColor: '#E5DAC6' }}
                          sandbox="allow-same-origin"
                        />
                      ) : (
                        <pre className="text-xs whitespace-pre-wrap">{active.text_body ?? ''}</pre>
                      )}
                      {active.text_body && (
                        <details className="text-xs">
                          <summary className="cursor-pointer font-semibold">Plain text</summary>
                          <pre className="mt-2 whitespace-pre-wrap text-[11px]">{active.text_body}</pre>
                        </details>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>
          )}

          {commsSubTab === 'previews' && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2 items-center">
                <label htmlFor="tpl-preview-select" className="text-xs font-semibold">
                  Template:
                </label>
                <select
                  id="tpl-preview-select"
                  value={selectedPreview}
                  onChange={(e) => setSelectedPreview(e.target.value)}
                  className="min-h-[44px] px-3 rounded-xl border text-xs bg-white"
                  style={{ borderColor: '#DDD2BE' }}
                >
                  {comms.templatePreviews.map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.key} {t.isSecurity ? '(Security)' : '(Optional)'}
                    </option>
                  ))}
                </select>
              </div>
              {(() => {
                const tpl =
                  comms.templatePreviews.find((t) => t.key === selectedPreview) ??
                  comms.templatePreviews[0];
                if (!tpl) return null;
                return (
                  <div className="space-y-2">
                    <p className="text-xs font-bold">Subject: {tpl.subject}</p>
                    <iframe
                      title={`Template preview ${tpl.key}`}
                      srcDoc={tpl.html}
                      className="w-full h-96 rounded-xl border bg-white"
                      style={{ borderColor: '#E5DAC6' }}
                      sandbox="allow-same-origin"
                    />
                  </div>
                );
              })()}
            </div>
          )}

          <div className="pt-2 border-t" style={{ borderColor: '#E5DAC6' }}>
            <h3 className="text-sm font-bold mb-1">Announcements ({comms.announcements.length})</h3>
            {comms.announcements.map((a) => (
              <p key={a.id} className="text-xs py-1"><strong>{a.title}</strong> ({a.audience}): {a.body}</p>
            ))}
          </div>
        </SikaCard>
      )}
      {settings && (
        <>
          <SikaCard>
            <h2 className="text-lg font-bold mb-2">Feature Flag Requests ({settings.flagRequests.length})</h2>
            {settings.flagRequests.map((f) => (
              <div key={f.id} className="p-2 rounded-xl border bg-white/70 flex items-center justify-between text-xs mb-2" style={{ borderColor: '#E5DAC6' }}>
                <span><strong>{f.flag_key}</strong> → {String(f.target_value)} · {f.status} · by {f.requester_name}</span>
                {f.status === 'pending' && platformRole === 'super_admin' && (
                  <SikaButton type="button" onClick={() => decideFlag(f.id, 'approved')}>Approve Flag</SikaButton>
                )}
              </div>
            ))}
          </SikaCard>
          <SikaCard>
            <h2 className="text-lg font-bold mb-2">Staff ({settings.staff.length}) &amp; Recent Audit Logs ({settings.auditLogs.length})</h2>
            {settings.staff.map((s) => (
              <p key={s.id} className="text-xs py-1">{s.full_name} ({s.email}) — <strong>{s.platform_role}</strong></p>
            ))}
          </SikaCard>
        </>
      )}
    </div>
  );
}
