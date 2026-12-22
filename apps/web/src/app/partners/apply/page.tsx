'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { AdinkraDiamond, KenteStripe, SikaButton, SikaCard } from '@sika/ui';
import { bffFetch } from '@/lib/browser-api';

export default function PartnerApplyPage() {
  const router = useRouter();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [registrationNumber, setRegistrationNumber] = useState('');
  const [submerchantPolicy, setSubmerchantPolicy] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const regRes = await bffFetch('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ fullName, email, phone, password }),
      });
      if (!regRes.ok) {
        setError((regRes.data as { message?: string })?.message ?? 'Registration failed');
        return;
      }
      const orgRes = await bffFetch<{ id: string }>('/api/proxy/organizations', {
        method: 'POST',
        body: JSON.stringify({
          type: 'reseller',
          displayName: companyName.trim(),
          legalName: companyName.trim(),
          supportEmail: email,
          supportPhone: phone,
        }),
      });
      if (!orgRes.ok) {
        setError((orgRes.data as { message?: string })?.message ?? 'Failed to create partner org');
        return;
      }
      await bffFetch(`/api/proxy/organizations/${orgRes.data.id}/business-profile`, {
        method: 'POST',
        body: JSON.stringify({
          businessType: 'limited_company',
          businessTier: 'registered',
          registrationNumber,
          partnerSubmerchantKycPolicy: submerchantPolicy,
          acceptTermsVersion: 'v1.0',
        }),
      });
      router.replace('/dashboard/activate');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <KenteStripe />
      <main className="flex-1 flex items-center justify-center p-4">
        <div className="w-full max-w-lg space-y-5">
          <div className="flex items-center gap-2">
            <AdinkraDiamond size={22} />
            <span className="text-xl font-bold" style={{ color: '#0F3D2E' }}>
              Sika Partner Program
            </span>
          </div>
          <SikaCard>
            <h1 className="text-2xl font-bold">Apply as a reseller or platform partner</h1>
            <p className="text-sm opacity-75 mt-1">
              Onboard your own sub-merchants through Sika with shared revenue and sandbox access.
            </p>
            {error && (
              <div role="alert" className="mt-3 p-3 rounded-xl text-sm font-medium bg-[#B4442B]/10 text-[#B4442B]">
                {error}
              </div>
            )}
            <form onSubmit={handleSubmit} className="mt-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold mb-1" htmlFor="p-name">Your name</label>
                  <input id="p-name" required value={fullName} onChange={(e) => setFullName(e.target.value)} className="w-full min-h-[44px] px-3 rounded-xl border bg-white" style={{ borderColor: '#DDD2BE' }} />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1" htmlFor="p-phone">Phone</label>
                  <input id="p-phone" required placeholder="0244123456" value={phone} onChange={(e) => setPhone(e.target.value)} className="w-full min-h-[44px] px-3 rounded-xl border bg-white" style={{ borderColor: '#DDD2BE' }} />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold mb-1" htmlFor="p-email">Work email</label>
                  <input id="p-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="w-full min-h-[44px] px-3 rounded-xl border bg-white" style={{ borderColor: '#DDD2BE' }} />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1" htmlFor="p-pass">Password</label>
                  <input id="p-pass" type="password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} className="w-full min-h-[44px] px-3 rounded-xl border bg-white" style={{ borderColor: '#DDD2BE' }} />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold mb-1" htmlFor="p-co">Company name</label>
                  <input id="p-co" required value={companyName} onChange={(e) => setCompanyName(e.target.value)} className="w-full min-h-[44px] px-3 rounded-xl border bg-white" style={{ borderColor: '#DDD2BE' }} />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1" htmlFor="p-reg">RGD Registration No.</label>
                  <input id="p-reg" required placeholder="CS123452024" value={registrationNumber} onChange={(e) => setRegistrationNumber(e.target.value)} className="w-full min-h-[44px] px-3 rounded-xl border bg-white" style={{ borderColor: '#DDD2BE' }} />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1" htmlFor="p-policy">
                  How will you verify your sub-merchants?
                </label>
                <textarea
                  id="p-policy"
                  required
                  rows={3}
                  value={submerchantPolicy}
                  onChange={(e) => setSubmerchantPolicy(e.target.value)}
                  className="w-full p-3 rounded-xl border bg-white text-sm"
                  style={{ borderColor: '#DDD2BE' }}
                  placeholder="Ghana Card + business registration verification before onboarding..."
                />
              </div>
              <SikaButton type="submit" disabled={busy} className="w-full">
                {busy ? 'Submitting...' : 'Submit Partner Application'}
              </SikaButton>
            </form>
            <p className="text-xs opacity-75 mt-4">
              <Link href="/login" className="underline font-semibold">Already have an account? Sign in</Link>
            </p>
          </SikaCard>
        </div>
      </main>
    </div>
  );
}
