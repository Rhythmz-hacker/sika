'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { formatMinor } from '@sika/shared/money';
import { SikaButton, SikaCard } from '@sika/ui';
import { useDashboard } from '@/components/dashboard-context';
import { bffFetch } from '@/lib/browser-api';

interface PaymentDetail {
  payment: {
    reference: string;
    amount_minor: string;
    fee_minor: string;
    net_minor: string;
    refunded_minor: string;
    rail: string;
    status: string;
    payer_name_resolved: string | null;
    payer_phone_e164: string | null;
    created_at: string;
  };
  attempts: Array<{
    id: string;
    attempt_number: number;
    provider_name: string;
    provider_reference: string | null;
    status: string;
  }>;
  refunds: Array<{
    id: string;
    reference: string;
    amount_minor: string;
    status: string;
  }>;
}

export default function PaymentDetailPage() {
  const { reference } = useParams<{ reference: string }>();
  const { org, livemode } = useDashboard();
  const [detail, setDetail] = useState<PaymentDetail | null>(null);
  const [refunding, setRefunding] = useState(false);
  const [refundAmountGhs, setRefundAmountGhs] = useState('');
  const [refundMsg, setRefundMsg] = useState('');
  const [refundErr, setRefundErr] = useState('');
  const [failureInfo, setFailureInfo] = useState<{ title: string; explanation: string; customerAction: string } | null>(null);
  const [disputeReason, setDisputeReason] = useState('');
  const [disputeFile, setDisputeFile] = useState<File | null>(null);
  const [disputeMsg, setDisputeMsg] = useState<string | null>(null);

  async function loadDetail() {
    if (!org || !reference) return;
    const res = await bffFetch<PaymentDetail>(
      `/api/proxy/organizations/${org.id}/payments/${reference}?livemode=${livemode}`,
    );
    if (res.ok) {
      setDetail(res.data);
      const st = res.data.payment.status;
      if (st === 'failed' || st === 'expired') {
        const exp = await bffFetch<{ title: string; explanation: string; customerAction: string }>(
          `/api/proxy/organizations/${org.id}/payments/${reference}/explain-failure`,
        );
        if (exp.ok) setFailureInfo(exp.data);
      }
    }
  }

  useEffect(() => {
    void loadDetail();
  }, [org, reference, livemode]);

  async function handleRefund() {
    if (!org || !reference) return;
    setRefunding(true);
    setRefundErr('');
    setRefundMsg('');
    const parsedMinor =
      refundAmountGhs.trim() !== '' ? Math.round(Number(refundAmountGhs) * 100) : undefined;
    const res = await bffFetch<{ reference?: string; status?: string; message?: string }>(
      `/api/proxy/organizations/${org.id}/payments/${reference}/refunds?livemode=${livemode}`,
      {
        method: 'POST',
        body: JSON.stringify(parsedMinor ? { amountMinor: parsedMinor } : {}),
      },
    );
    setRefunding(false);
    if (!res.ok) {
      setRefundErr(res.data?.message ?? 'Refund failed');
      return;
    }
    setRefundMsg(`Refund ${res.data.reference ?? ''} (${res.data.status ?? 'submitted'})`);
    await loadDetail();
  }

  if (!detail) return <div className="text-sm opacity-75">Loading payment...</div>;

  const p = detail.payment;
  const remainingMinor = BigInt(p.amount_minor) - BigInt(p.refunded_minor);
  const canRefund = p.status === 'succeeded' && remainingMinor > 0n;

  return (
    <div className="space-y-4">
      <Link href="/dashboard/payments" className="text-sm underline font-semibold inline-block">
        ← Back to Payments
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold font-mono">{p.reference}</h1>
        {canRefund && (
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="refund-amount" className="sr-only">
              Refund amount in GHS
            </label>
            <input
              id="refund-amount"
              name="refundAmountGhs"
              type="number"
              step="0.01"
              min="0.01"
              placeholder="Full amount"
              value={refundAmountGhs}
              onChange={(e) => setRefundAmountGhs(e.target.value)}
              className="w-36 min-h-[44px] px-3 rounded-xl border bg-white text-sm"
            />
            <SikaButton type="button" variant="danger" disabled={refunding} onClick={handleRefund}>
              {refunding ? 'Refunding...' : 'Refund Payment'}
            </SikaButton>
          </div>
        )}
      </div>

      {refundErr && (
        <div role="alert" className="p-3 rounded-xl text-sm font-medium" style={{ backgroundColor: '#B4442B', color: '#F3EBDD' }}>
          {refundErr}
        </div>
      )}
      {refundMsg && (
        <div role="status" className="p-3 rounded-xl text-sm font-medium" style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}>
          {refundMsg}
        </div>
      )}

      <SikaCard className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div>
          <p className="text-xs opacity-70">Amount</p>
          <p className="text-lg font-bold">{formatMinor(p.amount_minor)}</p>
        </div>
        <div>
          <p className="text-xs opacity-70">Fee</p>
          <p className="text-lg font-bold">{formatMinor(p.fee_minor)}</p>
        </div>
        <div>
          <p className="text-xs opacity-70">Net</p>
          <p className="text-lg font-bold">{formatMinor(p.net_minor)}</p>
        </div>
        <div>
          <p className="text-xs opacity-70">Status</p>
          <p className="text-lg font-bold capitalize">{p.status}</p>
        </div>
      </SikaCard>

      <SikaCard>
        <h2 className="text-base font-bold mb-2">Customer & Attempts</h2>
        <p className="text-sm mb-3">
          Account holder: <strong>{p.payer_name_resolved ?? '—'}</strong> ({p.payer_phone_e164 ?? 'Card'})
        </p>
        <ul className="space-y-1 text-sm">
          {detail.attempts.map((a) => (
            <li key={a.id}>
              Attempt #{a.attempt_number}: {a.provider_name} · {a.provider_reference ?? '—'} ·{' '}
              <strong>{a.status}</strong>
            </li>
          ))}
        </ul>
      </SikaCard>

      {detail.refunds.length > 0 && (
        <SikaCard>
          <h2 className="text-base font-bold mb-2">Refunds</h2>
          <ul className="space-y-1 text-sm">
            {detail.refunds.map((r) => (
              <li key={r.id}>
                <span className="font-mono">{r.reference}</span> · {formatMinor(r.amount_minor)} ·{' '}
                <strong>{r.status}</strong>
              </li>
            ))}
          </ul>
        </SikaCard>
      )}

      {failureInfo && (
        <SikaCard>
          <h2 className="text-base font-bold text-[#B4442B]">Why did this payment fail?</h2>
          <p className="text-sm font-semibold mt-1">{failureInfo.title}</p>
          <p className="text-sm opacity-80 mt-1">{failureInfo.explanation}</p>
          <p className="text-xs font-semibold mt-2 text-[#0F3D2E]">
            What the customer should do: {failureInfo.customerAction}
          </p>
        </SikaCard>
      )}

      <SikaCard>
        <h2 className="text-base font-bold mb-2">Raise Dispute / Upload Evidence</h2>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!org) return;
            const fd = new FormData();
            fd.append('reason', disputeReason);
            if (disputeFile) fd.append('file', disputeFile);
            const r = await fetch(`/api/proxy/organizations/${org.id}/payments/${reference}/dispute`, {
              method: 'POST',
              body: fd,
            });
            if (r.ok) {
              setDisputeReason('');
              setDisputeFile(null);
              setDisputeMsg('Dispute & evidence submitted to Sika Support.');
            }
          }}
          className="space-y-3"
        >
          <input
            required
            placeholder="Reason or note (e.g. Delivery receipt attached)"
            value={disputeReason}
            onChange={(e) => setDisputeReason(e.target.value)}
            className="w-full min-h-[44px] px-3 rounded-xl border bg-white text-sm"
            style={{ borderColor: '#DDD2BE' }}
          />
          <div className="flex flex-wrap items-center gap-3">
            <label className="min-h-[44px] px-3 rounded-xl border flex items-center text-xs font-semibold cursor-pointer bg-white" style={{ borderColor: '#DDD2BE' }}>
              <span>{disputeFile ? disputeFile.name : 'Attach evidence (JPG/PNG/PDF)'}</span>
              <input
                type="file"
                accept=".jpg,.jpeg,.png,.pdf"
                className="sr-only"
                onChange={(e) => setDisputeFile(e.target.files?.[0] ?? null)}
              />
            </label>
            <SikaButton type="submit" variant="secondary">Submit Dispute</SikaButton>
          </div>
          {disputeMsg && <p className="text-xs font-semibold text-[#0F3D2E]">{disputeMsg}</p>}
        </form>
      </SikaCard>
    </div>
  );
}
