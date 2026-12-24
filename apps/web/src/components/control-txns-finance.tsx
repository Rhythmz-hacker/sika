'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { MoneyText, SikaButton, SikaCard } from '@sika/ui';
import { bffFetch } from '@/lib/browser-api';

interface TxnPaymentRow {
  id: string;
  reference: string;
  amount_minor: string;
  fee_minor: string;
  net_minor: string;
  rail: string;
  status: string;
  livemode: boolean;
  merchant_name: string;
  created_at: string;
}

interface PaymentTimeline {
  payment: { id: string; reference: string; amount_minor: string; status: string; rail: string; merchant_name: string };
  routingDecision?: {
    providerCode?: string;
    reason?: string;
    fallbackUsed?: boolean;
    uncertainStayWithFirst?: boolean;
  } | null;
  statusHistory: Array<{ id: number; from_status: string | null; to_status: string; reason: string | null; created_at: string }>;
  attempts: Array<{ id: string; attempt_number: number; provider_name: string; status: string; provider_reference: string | null }>;
  callbacks: Array<{ id: number; provider_reference: string | null; signature_valid: boolean; received_at: string }>;
  ledgerEntries: Array<{ transaction_id: string; type: string; account_name: string; direction: string; amount_minor: string }>;
  webhookDeliveries: Array<{ event_type: string; status: string | null; last_http_status: number | null }>;
}

export function ControlTransactionsPanel({ platformRole }: { platformRole?: string }) {
  const canQueryProvider = platformRole === 'ops_admin' || platformRole === 'super_admin';
  const [payments, setPayments] = useState<TxnPaymentRow[]>([]);
  const [timeline, setTimeline] = useState<PaymentTimeline | null>(null);
  const [other, setOther] = useState<{
    refunds: Array<{ id: string; reference: string; payment_reference: string; amount_minor: string; status: string }>;
    stuckPayments: Array<{ id: string; reference: string; amount_minor: string; rail: string; status: string }>;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const [pRes, oRes] = await Promise.all([
      bffFetch<TxnPaymentRow[]>('/api/proxy/control/transactions/payments'),
      bffFetch<NonNullable<typeof other>>('/api/proxy/control/transactions/other'),
    ]);
    if (pRes.ok) setPayments(pRes.data);
    if (oRes.ok) setOther(oRes.data);
  }

  useEffect(() => {
    void load();
  }, []);

  async function openTimeline(id: string) {
    setError(null);
    const res = await bffFetch<PaymentTimeline>(`/api/proxy/control/transactions/payments/${id}`);
    if (res.ok) setTimeline(res.data);
    else setError((res.data as { message?: string })?.message ?? 'Failed to load timeline');
  }

  async function queryProvider(id: string) {
    setError(null);
    const res = await bffFetch<{ reference: string; currentStatus: string }>(
      `/api/proxy/control/transactions/payments/${id}/query-provider`,
      { method: 'POST', body: JSON.stringify({ reason: 'Control manual check' }) },
    );
    if (res.ok) setNotice(`Queried ${res.data.reference}: ${res.data.currentStatus}`);
    else setError((res.data as { message?: string })?.message ?? 'Query failed');
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Transactions</h1>
      {notice && <div className="p-3 rounded-xl text-sm bg-[#0F3D2E]/10 text-[#0F3D2E]">{notice}</div>}
      {error && <div role="alert" className="p-3 rounded-xl text-sm bg-[#B4442B]/10 text-[#B4442B]">{error}</div>}

      <SikaCard>
        <h2 className="text-lg font-bold mb-2">All Payments</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="border-b" style={{ borderColor: '#DDD2BE' }}>
                <th className="py-2 pr-3">Reference</th>
                <th className="py-2 pr-3">Merchant</th>
                <th className="py-2 pr-3">Rail</th>
                <th className="py-2 pr-3">Amount</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2">Timeline</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => (
                <tr key={p.id} className="border-b" style={{ borderColor: '#F0E7D8' }}>
                  <td className="py-2 pr-3 font-mono">{p.reference}</td>
                  <td className="py-2 pr-3">{p.merchant_name}</td>
                  <td className="py-2 pr-3">{p.rail}</td>
                  <td className="py-2 pr-3"><MoneyText minor={p.amount_minor} /></td>
                  <td className="py-2 pr-3">{p.status}</td>
                  <td className="py-2">
                    <button type="button" onClick={() => openTimeline(p.id)} className="underline font-semibold cursor-pointer">
                      Timeline
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </SikaCard>

      {timeline && (
        <SikaCard>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold">
              Payment Timeline: {timeline.payment.reference} ({timeline.payment.status})
            </h2>
            {canQueryProvider && (
              <button type="button" onClick={() => queryProvider(timeline.payment.id)} className="min-h-[44px] px-3 rounded-xl border text-xs font-semibold cursor-pointer" style={{ borderColor: '#DDD2BE' }}>
                Query provider now
              </button>
            )}
          </div>
          {timeline.routingDecision && (
            <div className="mt-2 p-2.5 rounded-xl border bg-white/70 text-xs" style={{ borderColor: '#E5DAC6' }}>
              <span className="font-bold">Routing decision:</span>{' '}
              <span className="font-mono">{timeline.routingDecision.providerCode ?? '—'}</span>
              {timeline.routingDecision.fallbackUsed ? ' · failover' : ''}
              {timeline.routingDecision.uncertainStayWithFirst ? ' · held on primary (uncertain)' : ''}
              {timeline.routingDecision.reason ? ` — ${timeline.routingDecision.reason}` : ''}
            </div>
          )}
          <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div>
              <p className="font-bold mb-1">Status History ({timeline.statusHistory.length})</p>
              {timeline.statusHistory.map((h) => (
                <p key={h.id} className="py-1 border-b" style={{ borderColor: '#F0E7D8' }}>
                  {h.from_status ?? 'new'} → {h.to_status}
                </p>
              ))}
            </div>
            <div>
              <p className="font-bold mb-1">Provider Attempts &amp; Callbacks</p>
              {timeline.attempts.map((a) => (
                <p key={a.id} className="py-1 border-b" style={{ borderColor: '#F0E7D8' }}>
                  #{a.attempt_number} {a.provider_name}: {a.status}
                </p>
              ))}
              {timeline.callbacks.map((c) => (
                <p key={c.id} className="py-1 border-b" style={{ borderColor: '#F0E7D8' }}>
                  Callback sig={c.signature_valid ? 'valid' : 'invalid'}
                </p>
              ))}
            </div>
            <div>
              <p className="font-bold mb-1">Ledger Entries ({timeline.ledgerEntries.length})</p>
              {timeline.ledgerEntries.map((le, idx) => (
                <p key={idx} className="py-1 border-b" style={{ borderColor: '#F0E7D8' }}>
                  {le.direction.toUpperCase()} {le.account_name}: <MoneyText minor={le.amount_minor} />
                </p>
              ))}
            </div>
          </div>
        </SikaCard>
      )}

      {other && (
        <SikaCard>
          <h2 className="text-lg font-bold mb-2">Stuck &amp; Refunds</h2>
          <p className="text-xs opacity-75">
            Stuck payments (&gt;10m pending): {other.stuckPayments.length} · Recent refunds: {other.refunds.length}
          </p>
        </SikaCard>
      )}
    </div>
  );
}

export function ControlFinancePanel() {
  const [settlements, setSettlements] = useState<Array<{ id: string; merchant_name: string; net_minor: string; status: string; hold_reason: string | null }>>([]);
  const [payouts, setPayouts] = useState<Array<{ id: string; reference: string; merchant_name: string; amount_minor: string; status: string; approved_by: string | null }>>([]);
  const [pool, setPool] = useState<{ frozen: boolean; latest: { bank_balance_minor: string; difference_minor: string } | null } | null>(null);
  const [recon, setRecon] = useState<{ items: Array<{ id: string; match: string; resolution: string; internal_amount_minor: string | null; external_amount_minor: string | null }> } | null>(null);
  const [ledger, setLedger] = useState<{
    accounts: Array<{ id: string; name: string; purpose: string; balance_minor: string; livemode: boolean }>;
    adjustments: Array<{ id: string; amount_minor: string; reason: string; status: string; requester_name: string }>;
  } | null>(null);

  const [debitId, setDebitId] = useState('');
  const [creditId, setCreditId] = useState('');
  const [adjMinor, setAdjMinor] = useState('1000');
  const [adjReason, setAdjReason] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const [sRes, pRes, poolRes, rRes, lRes] = await Promise.all([
      bffFetch<typeof settlements>('/api/proxy/control/finance/settlements'),
      bffFetch<typeof payouts>('/api/proxy/control/finance/payouts'),
      bffFetch<NonNullable<typeof pool>>('/api/proxy/control/finance/pool'),
      bffFetch<NonNullable<typeof recon>>('/api/proxy/control/finance/reconciliation'),
      bffFetch<NonNullable<typeof ledger>>('/api/proxy/control/finance/ledger'),
    ]);
    if (sRes.ok) setSettlements(sRes.data);
    if (pRes.ok) setPayouts(pRes.data);
    if (poolRes.ok) setPool(poolRes.data);
    if (rRes.ok) setRecon(rRes.data);
    if (lRes.ok) setLedger(lRes.data);
  }

  useEffect(() => {
    void load();
  }, []);

  async function actionPost(url: string, body: unknown, okMsg: string) {
    setError(null);
    const res = await bffFetch(url, { method: 'POST', body: JSON.stringify(body) });
    if (!res.ok) {
      setError((res.data as { message?: string })?.message ?? 'Action failed');
      return;
    }
    setNotice(okMsg);
    await load();
  }

  async function handleRequestAdj(e: FormEvent) {
    e.preventDefault();
    await actionPost(
      '/api/proxy/control/finance/ledger/adjustments',
      { debitAccountId: debitId, creditAccountId: creditId, amountMinor: Number(adjMinor), reason: adjReason },
      'Adjustment request created (awaiting second finance/ops approver).',
    );
    setAdjReason('');
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Finance &amp; Treasury</h1>
      {notice && <div className="p-3 rounded-xl text-sm bg-[#0F3D2E]/10 text-[#0F3D2E]">{notice}</div>}
      {error && <div role="alert" className="p-3 rounded-xl text-sm bg-[#B4442B]/10 text-[#B4442B]">{error}</div>}

      {/* Pool */}
      <SikaCard>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold">Pool &amp; Treasury</h2>
            <p className="text-xs opacity-75">
              Status: {pool?.frozen ? 'Payouts Frozen' : 'Healthy'} · Difference:{' '}
              {pool?.latest ? <MoneyText minor={pool.latest.difference_minor} /> : '₵0.00'}
            </p>
          </div>
          {pool?.frozen && (
            <SikaButton
              type="button"
              onClick={() =>
                actionPost('/api/proxy/control/finance/pool/clear-freeze', { reason: 'Reconciled bank statement' }, 'Pool freeze cleared.')
              }
            >
              Clear Freeze
            </SikaButton>
          )}
        </div>
      </SikaCard>

      {/* Payouts */}
      <SikaCard>
        <h2 className="text-lg font-bold mb-2">Payouts Queue ({payouts.length})</h2>
        {payouts.map((p) => (
          <div key={p.id} className="p-2.5 rounded-xl border bg-white/70 flex items-center justify-between text-xs mb-1.5" style={{ borderColor: '#E5DAC6' }}>
            <span>
              <strong>{p.reference}</strong> · {p.merchant_name} · <MoneyText minor={p.amount_minor} /> · {p.status}
            </span>
            {p.status === 'pending' && !p.approved_by && (
              <SikaButton
                type="button"
                onClick={() =>
                  actionPost(`/api/proxy/control/finance/payouts/${p.id}/approve`, { reason: 'Approved in Control' }, `Approved ${p.reference}`)
                }
              >
                Approve
              </SikaButton>
            )}
          </div>
        ))}
      </SikaCard>

      {/* Settlements */}
      <SikaCard>
        <h2 className="text-lg font-bold mb-2">Settlement Batches ({settlements.length})</h2>
        {settlements.map((s) => (
          <div key={s.id} className="p-2.5 rounded-xl border bg-white/70 flex items-center justify-between text-xs mb-1.5" style={{ borderColor: '#E5DAC6' }}>
            <span>
              {s.merchant_name} · <MoneyText minor={s.net_minor} /> · {s.status} {s.hold_reason ? `(${s.hold_reason})` : ''}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => actionPost(`/api/proxy/control/finance/settlements/${s.id}/release`, { reason: 'Verified in Control' }, 'Settlement released.')}
                className="underline font-semibold text-[#0F3D2E]"
              >
                Release
              </button>
              <button
                type="button"
                onClick={() => actionPost(`/api/proxy/control/finance/settlements/${s.id}/hold`, { reason: 'Manual risk hold' }, 'Settlement held.')}
                className="underline font-semibold text-[#B4442B]"
              >
                Hold
              </button>
            </div>
          </div>
        ))}
      </SikaCard>

      {/* Reconciliation */}
      <SikaCard>
        <h2 className="text-lg font-bold mb-2">Reconciliation Exceptions ({recon?.items.length ?? 0})</h2>
        {(recon?.items ?? []).map((item) => (
          <div key={item.id} className="p-2.5 rounded-xl border bg-white/70 flex items-center justify-between text-xs mb-1.5" style={{ borderColor: '#E5DAC6' }}>
            <span>{item.match} · {item.resolution}</span>
            {item.resolution === 'none' && (
              <button
                type="button"
                onClick={() =>
                  actionPost(`/api/proxy/control/finance/reconciliation/items/${item.id}/resolve`, { resolution: 'adjusted', note: 'Resolved in Control' }, 'Exception resolved.')
                }
                className="underline font-semibold"
              >
                Resolve
              </button>
            )}
          </div>
        ))}
      </SikaCard>

      {/* Ledger Explorer & Maker-Checker Adjustments */}
      <SikaCard>
        <h2 className="text-lg font-bold mb-2">Ledger Explorer &amp; Manual Adjustments</h2>
        <form onSubmit={handleRequestAdj} className="grid grid-cols-1 sm:grid-cols-4 gap-2 mb-4">
          <select value={debitId} onChange={(e) => setDebitId(e.target.value)} required className="min-h-[44px] px-2 rounded-xl border bg-white text-xs" style={{ borderColor: '#DDD2BE' }}>
            <option value="">Debit account...</option>
            {(ledger?.accounts ?? []).map((a) => (
              <option key={a.id} value={a.id}>{a.name} ({a.livemode ? 'live' : 'test'})</option>
            ))}
          </select>
          <select value={creditId} onChange={(e) => setCreditId(e.target.value)} required className="min-h-[44px] px-2 rounded-xl border bg-white text-xs" style={{ borderColor: '#DDD2BE' }}>
            <option value="">Credit account...</option>
            {(ledger?.accounts ?? []).map((a) => (
              <option key={a.id} value={a.id}>{a.name} ({a.livemode ? 'live' : 'test'})</option>
            ))}
          </select>
          <input required type="number" min={1} placeholder="Amount (pesewas)" value={adjMinor} onChange={(e) => setAdjMinor(e.target.value)} className="min-h-[44px] px-3 rounded-xl border bg-white text-xs" style={{ borderColor: '#DDD2BE' }} />
          <input required placeholder="Reason" value={adjReason} onChange={(e) => setAdjReason(e.target.value)} className="min-h-[44px] px-3 rounded-xl border bg-white text-xs" style={{ borderColor: '#DDD2BE' }} />
          <div className="sm:col-span-4">
            <SikaButton type="submit">Request Manual Adjustment</SikaButton>
          </div>
        </form>

        {(ledger?.adjustments ?? []).map((a) => (
          <div key={a.id} className="p-2.5 rounded-xl border bg-white/70 flex items-center justify-between text-xs mb-1.5" style={{ borderColor: '#E5DAC6' }}>
            <span>
              <MoneyText minor={a.amount_minor} /> · {a.reason} · by {a.requester_name} · <strong>{a.status}</strong>
            </span>
            {a.status === 'pending' && (
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => actionPost(`/api/proxy/control/finance/ledger/adjustments/${a.id}/decide`, { decision: 'approved', reason: 'Verified' }, 'Adjustment approved and posted.')}
                  className="underline font-semibold text-[#0F3D2E]"
                >
                  Approve
                </button>
                <button
                  type="button"
                  onClick={() => actionPost(`/api/proxy/control/finance/ledger/adjustments/${a.id}/decide`, { decision: 'rejected', reason: 'Rejected' }, 'Adjustment rejected.')}
                  className="underline font-semibold text-[#B4442B]"
                >
                  Reject
                </button>
              </div>
            )}
          </div>
        ))}
      </SikaCard>
    </div>
  );
}
