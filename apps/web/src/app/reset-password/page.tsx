'use client';

import Link from 'next/link';
import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { SikaButton, SikaCard } from '@sika/ui';

function ResetPasswordInner() {
  const params = useSearchParams();
  const token = params.get('token') ?? '';
  const [newPassword, setNewPassword] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const res = await fetch('/api/notifications/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'password-reset-confirm', token, newPassword }),
    });
    const data = (await res.json().catch(() => ({}))) as { reset?: boolean; message?: string };
    if (res.ok && data.reset) {
      setDone(true);
    } else {
      setError(data.message ?? 'Could not reset password.');
    }
  }

  return (
    <main className="min-h-screen flex items-center justify-center p-6" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <SikaCard className="max-w-md w-full space-y-4">
        <h1 className="text-2xl font-bold">Set a new password</h1>
        {error && <div role="alert" className="p-3 rounded-xl text-sm bg-[#B4442B]/10 text-[#B4442B]">{error}</div>}
        {done ? (
          <div className="space-y-3">
            <p className="text-sm">Your password has been updated and all sessions signed out.</p>
            <Link href="/login" className="inline-flex min-h-[44px] px-4 items-center rounded-xl text-sm font-semibold text-white" style={{ backgroundColor: '#0F3D2E' }}>
              Sign in
            </Link>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="space-y-3">
            <label className="block text-xs font-semibold">
              New password
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="mt-1 w-full min-h-[44px] px-3 rounded-xl border bg-white"
                style={{ borderColor: '#DDD2BE' }}
              />
            </label>
            <SikaButton type="submit">Update password</SikaButton>
          </form>
        )}
      </SikaCard>
    </main>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<div className="min-h-screen" style={{ backgroundColor: '#F3EBDD' }} />}>
      <ResetPasswordInner />
    </Suspense>
  );
}
