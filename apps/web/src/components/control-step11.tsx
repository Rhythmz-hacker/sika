'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { formatMinor } from '@sika/shared/money';
import { SikaButton, SikaCard } from '@sika/ui';
import { bffFetch } from '@/lib/browser-api';

interface Customer360Data {
  customer: {
    phoneE164: string;
    rawPhoneForActions: string;
    maskedPhone: string;
    displayName: string;
    email: string | null;
    blocklisted: boolean;
    blocklistHits: Array<{ id: string; reason: string; created_at: string }>;
    wallet: { id: string; kycTier: string; status: string } | null;
  };
  payments: Array<{
    id: string;
    reference: string;
    merchant_name: string;
    amount_minor: string;
    rail: string;
    status: string;
    failure_code: string | null;
    created_at: string;
  }>;
  refunds: Array<{ id: string; reference: string; payment_reference: string; amount_minor: string; status: string }>;
  tickets: Array<{ id: string; ticket_number: string; subject: string; status: string; sla_due_at: string }>;
  calls: Array<{ id: string; outcome: string; summary: string; staff_name: string; created_at: string }>;
  riskNotes: Array<{ id: string; note: string; staff_name: string; created_at: string }>;
  allowedActions: {
    resendReceipt: boolean;
    requeryPayment: boolean;
    openTicket: boolean;
    logCall: boolean;
    requestRefund: boolean;
    addRiskNote: boolean;
    addToWatchlist: boolean;
  };
}

export function ControlCustomer360Panel({ initialPhone = '' }: { initialPhone?: string }) {
  const [phoneInput, setPhoneInput] = useState(initialPhone);
  const [reason, setReason] = useState<'incoming_call' | 'ticket' | 'investigation'>('incoming_call');
  const [data, setData] = useState<Customer360Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [callSummary, setCallSummary] = useState('');
  const [riskNote, setRiskNote] = useState('');
  const [watchReason, setWatchReason] = useState('');
  const [ticketSub, setTicketSub] = useState('');

  async function lookup(phone = phoneInput) {
    if (!phone.trim()) return;
    setError(null);
    setNotice(null);
    const res = await bffFetch<Customer360Data>(
      `/api/proxy/control/customers/360?phone=${encodeURIComponent(phone.trim())}&reason=${reason}`,
    );
    if (!res.ok) {
      setError((res.data as { message?: string })?.message ?? 'Lookup failed');
      setData(null);
      return;
    }
    setData(res.data);
  }

  useEffect(() => {
    if (initialPhone) {
      setPhoneInput(initialPhone);
      void lookup(initialPhone);
    }
  }, [initialPhone]);

  async function logCall(e: FormEvent) {
    e.preventDefault();
    if (!data) return;
    const res = await bffFetch('/api/proxy/control/customers/360/call-log', {
      method: 'POST',
      body: JSON.stringify({ phone: data.customer.rawPhoneForActions, outcome: 'resolved', summary: callSummary }),
    });
    if (res.ok) {
      setCallSummary('');
      setNotice('Call logged.');
      void lookup(data.customer.rawPhoneForActions);
    }
  }

  async function addNote(e: FormEvent) {
    e.preventDefault();
    if (!data) return;
    const res = await bffFetch('/api/proxy/control/customers/360/risk-note', {
      method: 'POST',
      body: JSON.stringify({ phone: data.customer.rawPhoneForActions, note: riskNote }),
    });
    if (res.ok) {
      setRiskNote('');
      setNotice('Risk note added.');
      void lookup(data.customer.rawPhoneForActions);
    }
  }

  async function addWatchlist(e: FormEvent) {
    e.preventDefault();
    if (!data) return;
    const res = await bffFetch('/api/proxy/control/customers/360/watchlist', {
      method: 'POST',
      body: JSON.stringify({ phone: data.customer.rawPhoneForActions, reason: watchReason }),
    });
    if (res.ok) {
      setWatchReason('');
      setNotice('Added to watchlist.');
      void lookup(data.customer.rawPhoneForActions);
    }
  }

  async function openTicket(e: FormEvent) {
    e.preventDefault();
    if (!data) return;
    const res = await bffFetch('/api/proxy/control/customers/360/tickets', {
      method: 'POST',
      body: JSON.stringify({
        phone: data.customer.rawPhoneForActions,
        subject: ticketSub,
        description: ticketSub,
        category: 'complaint',
      }),
    });
    if (res.ok) {
      setTicketSub('');
      setNotice('Ticket opened.');
      void lookup(data.customer.rawPhoneForActions);
    }
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Customer 360 (Phone-First)</h1>
      <SikaCard>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void lookup();
          }}
          className="flex flex-col sm:flex-row gap-2"
        >
          <input
            type="tel"
            placeholder="Ghana phone (e.g. 0241234567 or +233241234567)"
            value={phoneInput}
            onChange={(e) => setPhoneInput(e.target.value)}
            className="flex-1 min-h-[44px] px-3 rounded-xl border bg-white text-sm"
            style={{ borderColor: '#DDD2BE' }}
          />
          <select
            aria-label="Lookup reason"
            value={reason}
            onChange={(e) => setReason(e.target.value as 'incoming_call' | 'ticket' | 'investigation')}
            className="min-h-[44px] px-3 rounded-xl border bg-white text-sm"
            style={{ borderColor: '#DDD2BE' }}
          >
            <option value="incoming_call">Incoming call</option>
            <option value="ticket">Support ticket</option>
            <option value="investigation">Investigation</option>
          </select>
          <SikaButton type="submit">Load Customer 360</SikaButton>
        </form>
      </SikaCard>

      {notice && <div className="p-3 rounded-xl text-sm bg-[#0F3D2E]/10 text-[#0F3D2E]">{notice}</div>}
      {error && <div role="alert" className="p-3 rounded-xl text-sm bg-[#B4442B]/10 text-[#B4442B]">{error}</div>}

      {data && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 space-y-4">
            <SikaCard>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-lg font-bold">{data.customer.displayName}</h2>
                  <p className="text-sm font-mono">{data.customer.phoneE164}</p>
                  {data.customer.wallet && (
                    <p className="text-xs opacity-75">
                      Wallet: {data.customer.wallet.kycTier} · {data.customer.wallet.status}
                    </p>
                  )}
                </div>
                <span
                  className="px-2.5 py-1 rounded-full text-xs font-bold uppercase"
                  style={{
                    backgroundColor: data.customer.blocklisted ? 'rgba(180,68,43,0.16)' : 'rgba(15,61,46,0.12)',
                    color: data.customer.blocklisted ? '#B4442B' : '#0F3D2E',
                  }}
                >
                  {data.customer.blocklisted ? 'Watchlisted' : 'Clear'}
                </span>
              </div>
            </SikaCard>

            <SikaCard>
              <h3 className="font-bold text-sm mb-2">Payments Across All Merchants ({data.payments.length})</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left border-b" style={{ borderColor: '#E5DAC6' }}>
                      <th className="py-2 pr-2">Ref</th>
                      <th className="py-2 pr-2">Merchant</th>
                      <th className="py-2 pr-2">Amount</th>
                      <th className="py-2 pr-2">Status</th>
                      <th className="py-2">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.payments.map((p) => (
                      <tr key={p.id} className="border-b" style={{ borderColor: '#F0E7D8' }}>
                        <td className="py-2 pr-2 font-mono">{p.reference}</td>
                        <td className="py-2 pr-2">{p.merchant_name}</td>
                        <td className="py-2 pr-2 font-semibold">{formatMinor(p.amount_minor)}</td>
                        <td className="py-2 pr-2">{p.status}{p.failure_code ? ` (${p.failure_code})` : ''}</td>
                        <td className="py-2">
                          {data.allowedActions.resendReceipt && (
                            <button
                              type="button"
                              onClick={async () => {
                                await bffFetch('/api/proxy/control/customers/360/resend-receipt', {
                                  method: 'POST',
                                  body: JSON.stringify({ paymentId: p.id }),
                                });
                                setNotice(`Receipt resent for ${p.reference}`);
                              }}
                              className="min-h-[36px] px-2 rounded-lg border text-xs cursor-pointer"
                            >
                              Resend receipt
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </SikaCard>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <SikaCard>
                <h3 className="font-bold text-sm mb-2">Tickets ({data.tickets.length})</h3>
                {data.tickets.map((t) => (
                  <p key={t.id} className="text-xs py-1 border-b" style={{ borderColor: '#F0E7D8' }}>
                    <span className="font-mono font-bold">{t.ticket_number}</span> · {t.subject} ({t.status})
                  </p>
                ))}
              </SikaCard>
              <SikaCard>
                <h3 className="font-bold text-sm mb-2">Call Logs &amp; Risk Notes</h3>
                {data.calls.map((c) => (
                  <p key={c.id} className="text-xs py-1 border-b" style={{ borderColor: '#F0E7D8' }}>
                    Call ({c.outcome}): {c.summary}
                  </p>
                ))}
                {data.riskNotes.map((n) => (
                  <p key={n.id} className="text-xs py-1 text-[#B4442B]">
                    Risk note: {n.note}
                  </p>
                ))}
              </SikaCard>
            </div>
          </div>

          <div className="space-y-4">
            <SikaCard>
              <h3 className="font-bold text-base mb-3">Quick Actions</h3>
              {data.allowedActions.logCall && (
                <form onSubmit={logCall} className="space-y-2 mb-4">
                  <input
                    required
                    placeholder="Log call summary..."
                    value={callSummary}
                    onChange={(e) => setCallSummary(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-xl border bg-white text-xs"
                  />
                  <SikaButton type="submit" className="w-full">Log Call</SikaButton>
                </form>
              )}
              {data.allowedActions.openTicket && (
                <form onSubmit={openTicket} className="space-y-2 mb-4">
                  <input
                    required
                    placeholder="Open complaint ticket..."
                    value={ticketSub}
                    onChange={(e) => setTicketSub(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-xl border bg-white text-xs"
                  />
                  <SikaButton type="submit" variant="secondary" className="w-full">Open Ticket</SikaButton>
                </form>
              )}
              {data.allowedActions.addRiskNote && (
                <form onSubmit={addNote} className="space-y-2 mb-4">
                  <input
                    required
                    placeholder="Add risk note..."
                    value={riskNote}
                    onChange={(e) => setRiskNote(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-xl border bg-white text-xs"
                  />
                  <SikaButton type="submit" variant="secondary" className="w-full">Add Risk Note</SikaButton>
                </form>
              )}
              {data.allowedActions.addToWatchlist && (
                <form onSubmit={addWatchlist} className="space-y-2">
                  <input
                    required
                    placeholder="Watchlist reason..."
                    value={watchReason}
                    onChange={(e) => setWatchReason(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-xl border bg-white text-xs"
                  />
                  <SikaButton type="submit" variant="danger" className="w-full">Add to Watchlist</SikaButton>
                </form>
              )}
            </SikaCard>
          </div>
        </div>
      )}
    </div>
  );
}

export function ControlRegulatoryStatusHealthPanel() {
  const [templates, setTemplates] = useState<Array<{ id: string; code: string; name: string; regulator: string; due_day_of_month: number }>>([]);
  const [reports, setReports] = useState<Array<{ id: string; template_name: string; regulator: string; period_month: string; status: string; submission_reference: string | null }>>([]);
  const [atRisk, setAtRisk] = useState<Array<{ organization_id: string; display_name: string; score: number; band: string; top_reasons: string[]; suggested_actions: string[] }>>([]);
  const [statusCfg, setStatusCfg] = useState<{ thresholds: Array<{ component_code: string; display_name: string; degraded_success_pct: string; down_success_pct: string }>; incidents: Array<{ id: string; title: string; component_code: string; kind: string; status: string }> } | null>(null);
  const [periodMonth, setPeriodMonth] = useState('2026-12');
  const [incTitle, setIncTitle] = useState('');
  const [incComp, setIncComp] = useState('mtn_momo');
  const [incMsg, setIncMsg] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const [tRes, rRes, arRes, sRes] = await Promise.all([
      bffFetch<typeof templates>('/api/proxy/control/regulatory/templates'),
      bffFetch<typeof reports>('/api/proxy/control/regulatory/reports'),
      bffFetch<typeof atRisk>('/api/proxy/control/health-scores/at-risk'),
      bffFetch<NonNullable<typeof statusCfg>>('/api/proxy/control/status/config'),
    ]);
    if (tRes.ok && Array.isArray(tRes.data)) setTemplates(tRes.data);
    if (rRes.ok && Array.isArray(rRes.data)) setReports(rRes.data);
    if (arRes.ok && Array.isArray(arRes.data)) setAtRisk(arRes.data);
    if (sRes.ok) setStatusCfg(sRes.data);
  }

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold">Regulatory Reports, Status &amp; Merchant Health</h1>
      {notice && <div className="p-3 rounded-xl text-sm bg-[#0F3D2E]/10 text-[#0F3D2E]">{notice}</div>}
      {error && <div role="alert" className="p-3 rounded-xl text-sm bg-[#B4442B]/10 text-[#B4442B]">{error}</div>}

      <SikaCard>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h2 className="text-lg font-bold">Merchants at Risk (Health Score &lt; 70)</h2>
          <SikaButton
            type="button"
            variant="secondary"
            onClick={async () => {
              await bffFetch('/api/proxy/control/health-scores/recalculate', { method: 'POST', body: JSON.stringify({}) });
              setNotice('Health scores recalculated.');
              void load();
            }}
          >
            Recalculate Scores
          </SikaButton>
        </div>
        {atRisk.length === 0 ? (
          <p className="text-sm opacity-70">All active merchants are currently healthy.</p>
        ) : (
          <div className="space-y-2">
            {atRisk.map((m) => (
              <div key={m.organization_id} className="p-3 rounded-xl border bg-white/75 flex flex-wrap justify-between gap-2 text-xs" style={{ borderColor: '#E5DAC6' }}>
                <div>
                  <p className="font-bold text-sm">{m.display_name} · Score {m.score}/100 ({m.band.toUpperCase()})</p>
                  <p className="opacity-75">Top reasons: {(m.top_reasons ?? []).join('; ') || 'Monitoring'}</p>
                </div>
                <span className="font-mono">{(m.suggested_actions ?? []).join(', ') || 'human review'}</span>
              </div>
            ))}
          </div>
        )}
      </SikaCard>

      <SikaCard>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <h2 className="text-lg font-bold">BoG / FIC Regulatory Returns</h2>
          <input
            type="text"
            aria-label="Period YYYY-MM"
            value={periodMonth}
            onChange={(e) => setPeriodMonth(e.target.value)}
            className="w-28 min-h-[44px] px-3 rounded-xl border bg-white text-sm"
          />
        </div>
        <div className="flex flex-wrap gap-2 mb-4">
          {templates.map((tpl) => (
            <SikaButton
              key={tpl.id}
              type="button"
              onClick={async () => {
                setError(null);
                const res = await bffFetch('/api/proxy/control/regulatory/reports/generate', {
                  method: 'POST',
                  body: JSON.stringify({ templateId: tpl.id, periodMonth }),
                });
                if (!res.ok) {
                  setError((res.data as { message?: string })?.message ?? 'Generation failed');
                  return;
                }
                setNotice(`Generated ${tpl.name} for ${periodMonth}`);
                void load();
              }}
            >
              Generate {tpl.regulator}: {tpl.code}
            </SikaButton>
          ))}
        </div>
        <div className="space-y-2 text-xs">
          {reports.map((r) => (
            <div key={r.id} className="p-3 rounded-xl border bg-white/75 flex flex-wrap items-center justify-between gap-2" style={{ borderColor: '#E5DAC6' }}>
              <span>
                <strong>{r.template_name}</strong> ({r.period_month}) · Status: <strong className="uppercase">{r.status}</strong>
                {r.submission_reference ? ` · Ref: ${r.submission_reference}` : ''}
              </span>
              <div className="flex gap-2">
                {r.status === 'prepared' && (
                  <button
                    type="button"
                    onClick={async () => {
                      await bffFetch(`/api/proxy/control/regulatory/reports/${r.id}/transition`, {
                        method: 'POST',
                        body: JSON.stringify({ action: 'review' }),
                      });
                      void load();
                    }}
                    className="min-h-[36px] px-2.5 rounded-lg border cursor-pointer"
                  >
                    Mark Reviewed
                  </button>
                )}
                {r.status === 'reviewed' && (
                  <button
                    type="button"
                    onClick={async () => {
                      await bffFetch(`/api/proxy/control/regulatory/reports/${r.id}/transition`, {
                        method: 'POST',
                        body: JSON.stringify({ action: 'approve' }),
                      });
                      void load();
                    }}
                    className="min-h-[36px] px-2.5 rounded-lg border cursor-pointer"
                  >
                    Compliance Approve
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </SikaCard>

      <SikaCard>
        <h2 className="text-lg font-bold mb-2">Public Status Page Incidents</h2>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const res = await bffFetch('/api/proxy/control/status/incidents', {
              method: 'POST',
              body: JSON.stringify({ title: incTitle, componentCode: incComp, message: incMsg }),
            });
            if (res.ok) {
              setIncTitle('');
              setIncMsg('');
              setNotice('Status incident published.');
              void load();
            }
          }}
          className="grid grid-cols-1 sm:grid-cols-4 gap-2 mb-3"
        >
          <input required placeholder="Incident title" value={incTitle} onChange={(e) => setIncTitle(e.target.value)} className="min-h-[44px] px-3 rounded-xl border bg-white text-sm" />
          <select value={incComp} onChange={(e) => setIncComp(e.target.value)} className="min-h-[44px] px-3 rounded-xl border bg-white text-sm">
            {(statusCfg?.thresholds ?? []).map((t) => (
              <option key={t.component_code} value={t.component_code}>{t.display_name}</option>
            ))}
          </select>
          <input required placeholder="Public message" value={incMsg} onChange={(e) => setIncMsg(e.target.value)} className="min-h-[44px] px-3 rounded-xl border bg-white text-sm" />
          <SikaButton type="submit">Publish Incident</SikaButton>
        </form>
      </SikaCard>
    </div>
  );
}
