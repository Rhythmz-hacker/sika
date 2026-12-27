'use client';

import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { SikaButton, SikaCard } from '@sika/ui';
import { useDashboard } from '@/components/dashboard-context';
import { bffFetch } from '@/lib/browser-api';

interface ChecklistResponse {
  organizationId: string;
  orgStatus: string;
  kycStatus: string;
  businessTier: string;
  businessType: string;
  profileComplete: boolean;
  payoutComplete: boolean;
  progress: { completed: number; total: number; percent: number };
  flags: { nameMatchFlagged: boolean; duplicateFlagged: boolean; flagNotes: string | null };
  items: Array<{
    docType: string;
    label: string;
    required: boolean;
    documentId: string | null;
    status: string;
    rejectionReason: string | null;
    requestedMoreNote: string | null;
    expiresAt: string | null;
  }>;
}

export default function ActivateAccountPage() {
  const { org } = useDashboard();
  const [checklist, setChecklist] = useState<ChecklistResponse | null>(null);
  const [businessTier, setBusinessTier] = useState<'starter' | 'registered'>('starter');
  const [businessType, setBusinessType] = useState('starter');
  const [regNumber, setRegNumber] = useState('');
  const [tin, setTin] = useState('');
  const [gpsAddress, setGpsAddress] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    if (!org) return;
    const res = await bffFetch<ChecklistResponse>(
      `/api/proxy/organizations/${org.id}/go-live-checklist`,
    );
    if (res.ok) {
      setChecklist(res.data);
      setBusinessTier((res.data.businessTier as 'starter' | 'registered') || 'starter');
      setBusinessType(res.data.businessType || 'starter');
    }
  }

  useEffect(() => {
    void load();
  }, [org]);

  async function saveProfile(e: FormEvent) {
    e.preventDefault();
    if (!org) return;
    setError(null);
    const res = await bffFetch(`/api/proxy/organizations/${org.id}/business-profile`, {
      method: 'POST',
      body: JSON.stringify({
        businessTier,
        businessType: businessTier === 'starter' ? 'starter' : businessType,
        registrationNumber: regNumber || undefined,
        tin: tin || undefined,
        gpsAddress: gpsAddress || undefined,
        acceptTermsVersion: 'v1.0',
      }),
    });
    if (!res.ok) {
      setError((res.data as { message?: string })?.message ?? 'Request failed');
      return;
    }
    setNotice('Business details saved.');
    await load();
  }

  async function uploadDoc(docType: string, e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !org) return;
    setError(null);
    const fd = new FormData();
    fd.append('docType', docType);
    fd.append('file', file);
    const res = await fetch(`/api/proxy/organizations/${org.id}/kyc-documents`, {
      method: 'POST',
      body: fd,
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      setError(body.message ?? 'Upload failed');
      return;
    }
    setNotice(`Uploaded ${docType.replace(/_/g, ' ')}.`);
    await load();
  }

  async function submitReview() {
    if (!org) return;
    setError(null);
    const res = await bffFetch(`/api/proxy/organizations/${org.id}/submit-kyc`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      setError((res.data as { message?: string })?.message ?? 'Request failed');
      return;
    }
    setNotice('Submitted for Sika Control review!');
    await load();
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold">Activate your account</h1>
        <p className="text-sm opacity-75 mt-1">
          Complete your checklist below to unlock live Mobile Money and card payments.
        </p>
      </div>

      {notice && (
        <div className="p-3 rounded-xl text-sm font-medium bg-[#0F3D2E]/10 text-[#0F3D2E]">{notice}</div>
      )}
      {error && (
        <div role="alert" className="p-3 rounded-xl text-sm font-medium bg-[#B4442B]/10 text-[#B4442B]">{error}</div>
      )}

      {checklist && (
        <SikaCard>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-bold">
                Progress: {checklist.progress.completed} of {checklist.progress.total} steps ({checklist.progress.percent}%)
              </p>
              <p className="text-xs opacity-75">
                Timeline: Test mode → {checklist.orgStatus === 'in_review' ? 'In review (current)' : checklist.orgStatus === 'live' ? 'Live (active)' : 'Submit for review'}
              </p>
            </div>
            <SikaButton type="button" onClick={submitReview}>
              Submit for review
            </SikaButton>
          </div>
          <div className="w-full h-3 rounded-full bg-black/10 mt-3 overflow-hidden">
            <div
              className="h-full transition-all"
              style={{ width: `${checklist.progress.percent}%`, backgroundColor: '#0F3D2E' }}
            />
          </div>
        </SikaCard>
      )}

      <SikaCard>
        <h2 className="text-lg font-bold">1. Business Level &amp; Registration</h2>
        <form onSubmit={saveProfile} className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold mb-1">Business level</label>
            <select
              value={businessTier}
              onChange={(e) => setBusinessTier(e.target.value as 'starter' | 'registered')}
              className="w-full min-h-[44px] px-3 rounded-xl border bg-white text-sm"
              style={{ borderColor: '#DDD2BE' }}
            >
              <option value="starter">Starter (not yet registered)</option>
              <option value="registered">Registered business</option>
            </select>
          </div>
          {businessTier === 'registered' && (
            <div>
              <label className="block text-xs font-semibold mb-1">Business type</label>
              <select
                value={businessType}
                onChange={(e) => setBusinessType(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl border bg-white text-sm"
                style={{ borderColor: '#DDD2BE' }}
              >
                <option value="sole_trader">Sole proprietor</option>
                <option value="partnership">Partnership</option>
                <option value="limited_company">Limited company</option>
                <option value="ngo">NGO / church</option>
                <option value="foreign_company">Foreign company</option>
              </select>
            </div>
          )}
          {businessTier === 'registered' && (
            <input
              placeholder="Registration number (RGD)"
              value={regNumber}
              onChange={(e) => setRegNumber(e.target.value)}
              className="min-h-[44px] px-3 rounded-xl border bg-white text-sm"
              style={{ borderColor: '#DDD2BE' }}
            />
          )}
          <input
            placeholder="GRA TIN"
            value={tin}
            onChange={(e) => setTin(e.target.value)}
            className="min-h-[44px] px-3 rounded-xl border bg-white text-sm"
            style={{ borderColor: '#DDD2BE' }}
          />
          <input
            placeholder="GhanaPost GPS address (e.g. GA-183-8164)"
            value={gpsAddress}
            onChange={(e) => setGpsAddress(e.target.value)}
            className="min-h-[44px] px-3 rounded-xl border bg-white text-sm"
            style={{ borderColor: '#DDD2BE' }}
          />
          <div className="sm:col-span-2">
            <SikaButton type="submit">Save business details</SikaButton>
          </div>
        </form>
      </SikaCard>

      {checklist && (
        <SikaCard>
          <h2 className="text-lg font-bold">2. Required Documents</h2>
          <div className="mt-3 space-y-2">
            {checklist.items.map((item) => (
              <div
                key={item.docType}
                className="p-3 rounded-xl border bg-white/70 flex flex-wrap items-center justify-between gap-3"
                style={{ borderColor: '#E5DAC6' }}
              >
                <div>
                  <p className="text-sm font-semibold">
                    {item.label} {!item.required && <span className="text-xs opacity-60">(Optional)</span>}
                  </p>
                  <p className="text-xs opacity-75">Status: {item.status}</p>
                  {item.rejectionReason && (
                    <p className="text-xs font-semibold text-[#B4442B]">
                      Rejected: {item.rejectionReason}
                    </p>
                  )}
                  {item.requestedMoreNote && (
                    <p className="text-xs font-semibold text-[#E2A72E]">
                      Note: {item.requestedMoreNote}
                    </p>
                  )}
                </div>
                <label
                  htmlFor={`kyc-upload-${item.docType}`}
                  className="min-h-[44px] min-w-[44px] px-4 py-2 rounded-xl border flex items-center justify-center text-sm font-semibold cursor-pointer bg-white"
                  style={{ borderColor: '#DDD2BE' }}
                >
                  <span>Upload JPG/PNG/PDF</span>
                  <input
                    id={`kyc-upload-${item.docType}`}
                    type="file"
                    aria-label={`Upload ${item.label}`}
                    accept=".jpg,.jpeg,.png,.pdf"
                    className="sr-only"
                    onChange={(e) => uploadDoc(item.docType, e)}
                  />
                </label>
              </div>
            ))}
          </div>
        </SikaCard>
      )}
    </div>
  );
}
