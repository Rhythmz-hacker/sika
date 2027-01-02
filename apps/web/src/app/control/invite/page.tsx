'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState, type FormEvent } from 'react';
import { AdinkraDiamond, KenteStripe, SikaButton, SikaCard } from '@sika/ui';
import { bffFetch } from '@/lib/browser-api';

interface InviteInfo {
  fullName: string;
  email: string;
  phoneMasked: string | null;
  roles: string[];
  expiresAt: string;
}

function StaffInviteInner() {
  const router = useRouter();
  const params = useSearchParams();
  const token = params.get('token') ?? '';

  const [invite, setInvite] = useState<InviteInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [codeSent, setCodeSent] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!token) {
      setError('Missing invite token.');
      return;
    }
    void fetch(`/api/control/invite?token=${encodeURIComponent(token)}`)
      .then(async (r) => {
        const d = (await r.json()) as InviteInfo & { message?: string };
        if (!r.ok) setError(d.message ?? 'Invalid or expired invite link.');
        else setInvite(d);
      })
      .catch(() => setError('Unable to verify invite link.'));
  }, [token]);

  async function handleSendCode() {
    setError(null);
    setLoading(true);
    try {
      const res = await bffFetch<{ ok?: boolean; message?: string }>('/api/control/invite', {
        method: 'POST',
        body: JSON.stringify({ action: 'send-code', token }),
      });
      if (!res.ok) setError(res.data?.message ?? 'Failed to send verification code');
      else setCodeSent(true);
    } finally {
      setLoading(false);
    }
  }

  async function handleAccept(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await bffFetch<{ ok?: boolean; message?: string }>('/api/control/invite', {
        method: 'POST',
        body: JSON.stringify({ action: 'accept', token, otpCode, password }),
      });
      if (!res.ok) {
        setError(res.data?.message ?? 'Could not accept invite');
        return;
      }
      router.replace('/control');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <KenteStripe />
      <main className="flex-1 flex items-center justify-center p-4">
        <div className="w-full max-w-md space-y-4">
          <div className="flex items-center gap-2 justify-center text-2xl font-bold" style={{ color: '#0F3D2E' }}>
            <AdinkraDiamond size={24} />
            <span>Sika Control Invite</span>
          </div>

          <SikaCard>
            {error && (
              <div role="alert" className="mb-3 p-3 rounded-xl text-sm bg-[#B4442B]/10 text-[#B4442B]">
                {error}
              </div>
            )}

            {invite ? (
              <div className="space-y-4">
                <div>
                  <h1 className="text-xl font-bold">Akwaaba, {invite.fullName}</h1>
                  <p className="text-xs opacity-75 mt-1">
                    {invite.email} · Phone: {invite.phoneMasked ?? '—'}
                  </p>
                  <p className="text-xs mt-2">
                    Assigned roles: <strong>{invite.roles.join(', ')}</strong>
                  </p>
                </div>

                {!codeSent ? (
                  <SikaButton type="button" onClick={handleSendCode} disabled={loading}>
                    Send SMS Verification Code
                  </SikaButton>
                ) : (
                  <form onSubmit={handleAccept} className="space-y-3">
                    <div>
                      <label htmlFor="invite-otp" className="block text-xs font-semibold mb-1">
                        6-digit SMS code
                      </label>
                      <input
                        id="invite-otp"
                        required
                        value={otpCode}
                        onChange={(e) => setOtpCode(e.target.value)}
                        placeholder="123456"
                        className="w-full min-h-[44px] px-3 rounded-xl border bg-white text-sm"
                        style={{ borderColor: '#DDD2BE' }}
                      />
                    </div>
                    <div>
                      <label htmlFor="invite-password" className="block text-xs font-semibold mb-1">
                        Set password (10+ characters)
                      </label>
                      <input
                        id="invite-password"
                        type="password"
                        required
                        minLength={10}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="w-full min-h-[44px] px-3 rounded-xl border bg-white text-sm"
                        style={{ borderColor: '#DDD2BE' }}
                      />
                    </div>
                    <SikaButton type="submit" disabled={loading}>
                      {loading ? 'Activating...' : 'Activate & Open Sika Control'}
                    </SikaButton>
                  </form>
                )}
              </div>
            ) : !error ? (
              <p className="text-sm opacity-75">Loading invite...</p>
            ) : null}
          </SikaCard>
        </div>
      </main>
    </div>
  );
}

export default function ControlInvitePage() {
  return (
    <Suspense fallback={<div className="min-h-screen" style={{ backgroundColor: '#F3EBDD' }} />}>
      <StaffInviteInner />
    </Suspense>
  );
}
