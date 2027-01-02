'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { CURRENT_LEGAL_VERSIONS } from '@sika/shared/legal';
import { AdinkraDiamond, KenteStripe, SikaButton, SikaCard } from '@sika/ui';
import { bffFetch } from '@/lib/browser-api';

export default function DeveloperSignupPage() {
  const router = useRouter();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [projectName, setProjectName] = useState('');
  const [acceptedLegal, setAcceptedLegal] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const regRes = await bffFetch<{ user: { id: string } }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          fullName,
          email,
          phone,
          password,
          acceptedTermsVersion: CURRENT_LEGAL_VERSIONS.terms,
          acceptedPrivacyVersion: CURRENT_LEGAL_VERSIONS.privacy,
        }),
      });
      if (!regRes.ok) {
        setError((regRes.data as { message?: string })?.message ?? 'Registration failed');
        return;
      }
      const orgRes = await bffFetch<{ id: string }>('/api/proxy/organizations', {
        method: 'POST',
        body: JSON.stringify({
          type: 'developer',
          displayName: projectName.trim() || `${fullName.trim()} Dev`,
          supportEmail: email,
          supportPhone: phone,
        }),
      });
      if (!orgRes.ok) {
        setError((orgRes.data as { message?: string })?.message ?? 'Failed to create developer org');
        return;
      }
      router.replace('/console');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <KenteStripe />
      <main className="flex-1 flex items-center justify-center p-4">
        <div className="w-full max-w-md space-y-5">
          <div className="flex items-center gap-2">
            <AdinkraDiamond size={22} />
            <span className="text-xl font-bold" style={{ color: '#0F3D2E' }}>
              Sika Developers
            </span>
          </div>
          <SikaCard>
            <h1 className="text-2xl font-bold">Create a developer account</h1>
            <p className="text-sm opacity-75 mt-1">
              Get instant sandbox keys and webhook tools. Take live payments anytime by connecting a business.
            </p>
            {error && (
              <div role="alert" className="mt-3 p-3 rounded-xl text-sm font-medium bg-[#B4442B]/10 text-[#B4442B]">
                {error}
              </div>
            )}
            <form onSubmit={handleSubmit} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-semibold mb-1" htmlFor="dev-name">
                  Your full name
                </label>
                <input
                  id="dev-name"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
                  style={{ borderColor: '#DDD2BE' }}
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1" htmlFor="dev-project">
                  Project or studio name
                </label>
                <input
                  id="dev-project"
                  required
                  placeholder="Kofi Labs"
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
                  style={{ borderColor: '#DDD2BE' }}
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1" htmlFor="dev-email">
                  Email
                </label>
                <input
                  id="dev-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
                  style={{ borderColor: '#DDD2BE' }}
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1" htmlFor="dev-phone">
                  Ghana phone number
                </label>
                <input
                  id="dev-phone"
                  required
                  placeholder="0244123456"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
                  style={{ borderColor: '#DDD2BE' }}
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1" htmlFor="dev-pass">
                  Password (10+ characters)
                </label>
                <input
                  id="dev-pass"
                  type="password"
                  required
                  minLength={10}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
                  style={{ borderColor: '#DDD2BE' }}
                />
              </div>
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
              <SikaButton type="submit" disabled={busy || !acceptedLegal} className="w-full">
                {busy ? 'Creating sandbox...' : 'Open Developer Console'}
              </SikaButton>
            </form>
            <p className="text-xs opacity-75 mt-4">
              Selling products yourself?{' '}
              <Link href="/signup" className="underline font-semibold">
                Sign up as a merchant
              </Link>
              {' · '}
              <Link href="/partners/apply" className="underline font-semibold">
                Partner application
              </Link>
            </p>
          </SikaCard>
        </div>
      </main>
    </div>
  );
}
