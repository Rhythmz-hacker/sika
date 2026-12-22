'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AdinkraDiamond, KenteStripe, SikaButton, SikaCard } from '@sika/ui';
import { bffFetch } from '@/lib/browser-api';

const REASON_MESSAGES: Record<string, string> = {
  session_ended: 'Your session ended. Please sign in again.',
  password_changed: 'Password updated. All sessions were signed out—please sign in with your new password.',
  signed_out: 'You have been signed out.',
};

export default function LoginPage() {
  const router = useRouter();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [loginChallenge, setLoginChallenge] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const reason = params.get('reason');
    if (reason && REASON_MESSAGES[reason]) {
      setNotice(REASON_MESSAGES[reason]);
      return;
    }
    // Also redirect away if a valid session exists (e.g. browser Back / bfcache)
    void bffFetch<{ platformRole?: string }>('/api/proxy/auth/me').then((res) => {
      if (res.ok) {
        const isStaff = res.data?.platformRole && res.data.platformRole !== 'none';
        router.replace(isStaff ? '/control' : '/dashboard');
      }
    });
  }, [router]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await bffFetch<{
        requiresOtp?: boolean;
        loginChallenge?: string;
        message?: string;
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier, password }),
      });

      if (!res.ok) {
        setError(res.data?.message ?? 'Sign in failed');
        return;
      }

      if (res.data.requiresOtp) {
        setLoginChallenge(res.data.loginChallenge ?? null);
        return;
      }

      const meRes = await bffFetch<{ platformRole?: string }>('/api/proxy/auth/me');
      const isStaff = meRes.ok && meRes.data?.platformRole && meRes.data.platformRole !== 'none';
      router.replace(isStaff ? '/control' : '/dashboard');
    } finally {
      setLoading(false);
    }
  }

  async function handleOtpVerify(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await bffFetch<{ verified?: boolean; message?: string }>('/api/auth/otp-verify', {
        method: 'POST',
        body: JSON.stringify({
          destination: identifier,
          code: otpCode,
          loginChallenge,
        }),
      });
      if (!res.ok) {
        setError(res.data?.message ?? 'Invalid OTP code');
        return;
      }
      const meRes = await bffFetch<{ platformRole?: string }>('/api/proxy/auth/me');
      const isStaff = meRes.ok && meRes.data?.platformRole && meRes.data.platformRole !== 'none';
      router.replace(isStaff ? '/control' : '/dashboard');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col">
      <KenteStripe />
      <main className="flex-1 max-w-md w-full mx-auto px-4 py-12 space-y-6">
        <div className="flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2 text-xl font-bold" style={{ color: '#0F3D2E' }}>
            <AdinkraDiamond size={20} />
            <span>Sika</span>
          </Link>
          <Link href="/signup" className="text-sm font-semibold underline min-h-[44px] flex items-center">
            Create account
          </Link>
        </div>

        {notice && (
          <div
            role="status"
            className="p-3 rounded-xl text-sm font-medium border"
            style={{ backgroundColor: '#FBF7F0', borderColor: '#E2A72E', color: '#14201B' }}
          >
            {notice}
          </div>
        )}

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
          {!loginChallenge ? (
            <form onSubmit={handleLogin} className="space-y-4">
              <h1 className="text-2xl font-bold">
                Akwaaba back. <span className="font-accent">Sign in</span>
              </h1>
              <label className="block space-y-1">
                <span className="text-sm font-semibold">Email or Ghana phone</span>
                <input
                  required
                  name="identifier"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="afua@kitchen.gh or 0244123456"
                  className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-sm font-semibold">Password</span>
                <input
                  required
                  type="password"
                  name="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
                />
              </label>
              <SikaButton type="submit" disabled={loading} className="w-full">
                {loading ? 'Signing in...' : 'Sign in'}
              </SikaButton>
            </form>
          ) : (
            <form onSubmit={handleOtpVerify} className="space-y-4">
              <h1 className="text-2xl font-bold">
                New device check <span className="font-accent">OTP</span>
              </h1>
              <p className="text-sm opacity-80">
                Enter the 6-digit verification code sent to confirm this device.
              </p>
              <label className="block space-y-1">
                <span className="text-sm font-semibold">6-digit code</span>
                <input
                  required
                  name="otpCode"
                  inputMode="numeric"
                  maxLength={6}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  placeholder="123456"
                  className="w-full min-h-[44px] px-3 rounded-xl border bg-white tracking-widest text-lg"
                />
              </label>
              <SikaButton type="submit" disabled={loading} className="w-full">
                {loading ? 'Verifying...' : 'Verify & Sign in'}
              </SikaButton>
            </form>
          )}
        </SikaCard>
      </main>
    </div>
  );
}
