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
    routingRules: Array<{ id: string; rail: string; provider_code: string; priority: number; active: boolean }>;
    incidents: Array<{ id: string; provider_code: string; title: string; status: string }>;
  } | null>(null);
  const [sys, setSys] = useState<{ services: { api: string; postgres: string; redis: string }; queues: { pending: number; gave_up: number } } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const [pRes, sRes] = await Promise.all([
      bffFetch<NonNullable<typeof prov>>('/api/proxy/control/providers'),
      bffFetch<NonNullable<typeof sys>>('/api/proxy/control/system'),
    ]);
    if (pRes.ok) setProv(pRes.data);
    else setError((pRes.data as { message?: string })?.message ?? 'Access denied');
    if (sRes.ok) setSys(sRes.data);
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

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Providers, Routing &amp; System Health</h1>
      {notice && <div className="p-3 rounded-xl text-sm bg-[#0F3D2E]/10 text-[#0F3D2E]">{notice}</div>}
      {error && <div role="alert" className="p-3 rounded-xl text-sm bg-[#B4442B]/10 text-[#B4442B]">{error}</div>}
      {sys && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <SikaCard><p className="text-xs opacity-70">API</p><p className="text-xl font-bold">{sys.services.api}</p></SikaCard>
          <SikaCard><p className="text-xs opacity-70">Postgres</p><p className="text-xl font-bold">{sys.services.postgres}</p></SikaCard>
          <SikaCard><p className="text-xs opacity-70">Redis</p><p className="text-xl font-bold">{sys.services.redis}</p></SikaCard>
          <SikaCard><p className="text-xs opacity-70">Webhooks Pending</p><p className="text-xl font-bold">{sys.queues.pending}</p></SikaCard>
        </div>
      )}
      {prov && (
        <SikaCard>
          <h2 className="text-lg font-bold mb-2">Providers &amp; Circuit Breakers</h2>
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
      )}
    </div>
  );
}

export function ControlStep9Panel({ platformRole }: { platformRole?: string }) {
  const [comms, setComms] = useState<{ announcements: Array<{ id: string; title: string; body: string; audience: string }> } | null>(null);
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
        <SikaCard>
          <h2 className="text-lg font-bold mb-2">Announcements ({comms.announcements.length})</h2>
          {comms.announcements.map((a) => (
            <p key={a.id} className="text-xs py-1"><strong>{a.title}</strong> ({a.audience}): {a.body}</p>
          ))}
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
