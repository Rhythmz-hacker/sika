'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CURRENT_LEGAL_VERSIONS } from '@sika/shared/legal';
import { AdinkraDiamond, KenteStripe, SikaButton, SikaCard } from '@sika/ui';
import { bffFetch } from '@/lib/browser-api';

const STEPS = ['You', 'Business', 'Payouts', 'Done'] as const;

export default function SignupPage() {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // Step 1: You
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [acceptedLegal, setAcceptedLegal] = useState(true);

  // Step 2: Business
  const [orgId, setOrgId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [businessType, setBusinessType] = useState<'sole_trader' | 'limited_company'>('sole_trader');
  const [registrationNumber, setRegistrationNumber] = useState('');

  // Step 3: Payouts (MoMo first)
  const [kind, setKind] = useState<'mobile_money' | 'bank'>('mobile_money');
  const [rail, setRail] = useState<'mtn_momo' | 'telecel_cash' | 'at_money'>('mtn_momo');
  const [bankCode, setBankCode] = useState('GCB');
  const [accountNumber, setAccountNumber] = useState('');
  const [resolvedName, setResolvedName] = useState('');

  async function handleStep1(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await bffFetch<{ user?: { id: string }; message?: string }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          fullName,
          email,
          phone: phone || undefined,
          password,
          acceptedTermsVersion: CURRENT_LEGAL_VERSIONS.terms,
          acceptedPrivacyVersion: CURRENT_LEGAL_VERSIONS.privacy,
        }),
      });
      if (!res.ok) {
        setError(res.data?.message ?? 'Could not create account');
        return;
      }
      setStep(1);
    } finally {
      setLoading(false);
    }
  }

  async function handleStep2(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const orgRes = await bffFetch<{ id: string; message?: string }>('/api/proxy/organizations', {
        method: 'POST',
        body: JSON.stringify({ type: 'merchant', displayName }),
      });
      if (!orgRes.ok) {
        setError(orgRes.data?.message ?? 'Could not create organization');
        return;
      }
      const createdOrgId = orgRes.data.id;
      setOrgId(createdOrgId);

      const bpRes = await bffFetch<{ message?: string }>(
        `/api/proxy/organizations/${createdOrgId}/business-profile`,
        {
          method: 'POST',
          body: JSON.stringify({
            businessType,
            registrationNumber: businessType === 'limited_company' ? registrationNumber : undefined,
            acceptTermsVersion: '2026-01',
          }),
        },
      );
      if (!bpRes.ok) {
        setError(bpRes.data?.message ?? 'Could not save business profile');
        return;
      }
      setStep(2);
    } finally {
      setLoading(false);
    }
  }

  async function handleStep3(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const saRes = await bffFetch<{ resolvedName?: string; message?: string }>(
        `/api/proxy/organizations/${orgId}/settlement-accounts`,
        {
          method: 'POST',
          body: JSON.stringify({
            kind,
            rail: kind === 'mobile_money' ? rail : undefined,
            bankCode: kind === 'bank' ? bankCode : undefined,
            accountNumber,
            isDefault: true,
          }),
        },
      );
      if (!saRes.ok) {
        setError(saRes.data?.message ?? 'Could not save payout account');
        return;
      }
      setResolvedName(saRes.data.resolvedName ?? '');
      setStep(3);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col">
      <KenteStripe />
      <main className="flex-1 max-w-xl w-full mx-auto px-4 py-10 space-y-6">
        <div className="flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2 text-xl font-bold" style={{ color: '#0F3D2E' }}>
            <AdinkraDiamond size={20} />
            <span>Sika</span>
          </Link>
          <span className="text-sm font-medium opacity-75">
            Step {step + 1} of 4: {STEPS[step]}
          </span>
        </div>

        {/* Stepper */}
        <div className="grid grid-cols-4 gap-2" aria-label="Onboarding progress">
          {STEPS.map((label, idx) => (
            <div
              key={label}
              className="rounded-lg px-2 py-2 text-center text-xs font-semibold border"
              style={{
                backgroundColor: idx <= step ? '#0F3D2E' : '#FBF7F0',
                color: idx <= step ? '#F3EBDD' : '#14201B',
                borderColor: '#DDD2BE',
              }}
            >
              {idx + 1}. {label}
            </div>
          ))}
        </div>

        {error && (
          <div
            role="alert"
            className="p-3 rounded-xl text-sm font-medium"
            style={{ backgroundColor: '#B4442B', color: '#F3EBDD' }}
          >
            {error}
          </div>
        )}

        <SikaCard>
          {step === 0 && (
            <form onSubmit={handleStep1} className="space-y-4">
              <div>
                <h1 className="text-2xl font-bold">
                  Akwaaba! <span className="font-accent">Tell us about you</span>
                </h1>
                <p className="text-sm opacity-75 mt-1">Start accepting Mobile Money and cards in minutes.</p>
              </div>
              <label className="block space-y-1">
                <span className="text-sm font-semibold">Full name</span>
                <input
                  required
                  name="fullName"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Afua Serwaa Mensah"
                  className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-sm font-semibold">Email</span>
                <input
                  required
                  type="email"
                  name="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="afua@kitchen.gh"
                  className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-sm font-semibold">Ghana Phone (for SMS OTP)</span>
                <input
                  name="phone"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="0244123456"
                  className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-sm font-semibold">Password</span>
                <input
                  required
                  type="password"
                  name="password"
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
                />
              </label>
              <label className="flex items-start gap-2.5 min-h-[44px] py-1 cursor-pointer text-xs">
                <input
                  type="checkbox"
                  required
                  checked={acceptedLegal}
                  onChange={(e) => setAcceptedLegal(e.target.checked)}
                  className="mt-0.5 h-5 w-5 shrink-0"
                />
                <span>
                  I accept the{' '}
                  <Link href="/terms" className="underline font-semibold" target="_blank">
                    Terms of Service ({CURRENT_LEGAL_VERSIONS.terms})
                  </Link>{' '}
                  and{' '}
                  <Link href="/privacy" className="underline font-semibold" target="_blank">
                    Privacy Policy ({CURRENT_LEGAL_VERSIONS.privacy})
                  </Link>
                  .
                </span>
              </label>
              <SikaButton type="submit" disabled={loading || !acceptedLegal} className="w-full">
                {loading ? 'Creating account...' : 'Continue to Business'}
              </SikaButton>
            </form>
          )}

          {step === 1 && (
            <form onSubmit={handleStep2} className="space-y-4">
              <h1 className="text-2xl font-bold">
                Your <span className="font-accent">Business</span>
              </h1>
              <label className="block space-y-1">
                <span className="text-sm font-semibold">Business display name</span>
                <input
                  required
                  name="displayName"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Afua's Kitchen"
                  className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-sm font-semibold">Business type</span>
                <select
                  name="businessType"
                  value={businessType}
                  onChange={(e) => setBusinessType(e.target.value as 'sole_trader' | 'limited_company')}
                  className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
                >
                  <option value="sole_trader">Sole Trader</option>
                  <option value="limited_company">Limited Company</option>
                </select>
              </label>
              {businessType === 'limited_company' && (
                <label className="block space-y-1">
                  <span className="text-sm font-semibold">RGD Registration number</span>
                  <input
                    required
                    name="registrationNumber"
                    value={registrationNumber}
                    onChange={(e) => setRegistrationNumber(e.target.value)}
                    placeholder="CS123456789"
                    className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
                  />
                </label>
              )}
              <SikaButton type="submit" disabled={loading} className="w-full">
                {loading ? 'Saving...' : 'Continue to Payouts'}
              </SikaButton>
            </form>
          )}

          {step === 2 && (
            <form onSubmit={handleStep3} className="space-y-4">
              <h1 className="text-2xl font-bold">
                Where should we send <span className="font-accent">your payouts?</span>
              </h1>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setKind('mobile_money')}
                  className="min-h-[44px] rounded-xl font-semibold text-sm border cursor-pointer"
                  style={{
                    backgroundColor: kind === 'mobile_money' ? '#0F3D2E' : '#FFFFFF',
                    color: kind === 'mobile_money' ? '#F3EBDD' : '#14201B',
                  }}
                >
                  Mobile Money (First)
                </button>
                <button
                  type="button"
                  onClick={() => setKind('bank')}
                  className="min-h-[44px] rounded-xl font-semibold text-sm border cursor-pointer"
                  style={{
                    backgroundColor: kind === 'bank' ? '#0F3D2E' : '#FFFFFF',
                    color: kind === 'bank' ? '#F3EBDD' : '#14201B',
                  }}
                >
                  Ghana Bank Account
                </button>
              </div>

              {kind === 'mobile_money' ? (
                <label className="block space-y-1">
                  <span className="text-sm font-semibold">Network</span>
                  <select
                    name="rail"
                    value={rail}
                    onChange={(e) => setRail(e.target.value as 'mtn_momo' | 'telecel_cash' | 'at_money')}
                    className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
                  >
                    <option value="mtn_momo">MTN MoMo</option>
                    <option value="telecel_cash">Telecel Cash</option>
                    <option value="at_money">AT Money</option>
                  </select>
                </label>
              ) : (
                <label className="block space-y-1">
                  <span className="text-sm font-semibold">Bank code</span>
                  <input
                    name="bankCode"
                    value={bankCode}
                    onChange={(e) => setBankCode(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
                  />
                </label>
              )}

              <label className="block space-y-1">
                <span className="text-sm font-semibold">
                  {kind === 'mobile_money' ? 'MoMo number' : 'Account number'}
                </span>
                <input
                  required
                  name="accountNumber"
                  value={accountNumber}
                  onChange={(e) => setAccountNumber(e.target.value)}
                  placeholder={kind === 'mobile_money' ? '0244123456' : '1234567890123'}
                  className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
                />
              </label>

              <SikaButton type="submit" disabled={loading} className="w-full">
                {loading ? 'Verifying account...' : 'Verify & Finish'}
              </SikaButton>
            </form>
          )}

          {step === 3 && (
            <div className="space-y-4 text-center py-2">
              <div className="flex justify-center">
                <AdinkraDiamond size={36} />
              </div>
              <h1 className="text-2xl font-bold" style={{ color: '#0F3D2E' }}>
                Ayekoo! <span className="font-accent">You are ready in Test Mode</span>
              </h1>
              <p className="text-sm opacity-80">
                Payout account verified as <strong>{resolvedName}</strong>. Medaase for choosing Sika.
              </p>
              <SikaButton onClick={() => router.replace('/dashboard')} className="w-full">
                Go to Dashboard
              </SikaButton>
            </div>
          )}
        </SikaCard>
      </main>
    </div>
  );
}
