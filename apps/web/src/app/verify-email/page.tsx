'use client';

import Link from 'next/link';
import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { SikaCard } from '@sika/ui';

function VerifyEmailInner() {
  const params = useSearchParams();
  const token = params.get('token') ?? '';
  const [status, setStatus] = useState<'loading' | 'ok' | 'error'>('loading');
  const [message, setMessage] = useState('Verifying your email address...');

  useEffect(() => {
    if (!token) {
      setStatus('error');
      setMessage('Missing verification token.');
      return;
    }
    fetch(`/api/notifications/action?action=verify-email&token=${encodeURIComponent(token)}`)
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as { verified?: boolean; message?: string };
        if (res.ok && data.verified) {
          setStatus('ok');
          setMessage('Medaase! Your email address is now verified.');
        } else {
          setStatus('error');
          setMessage(data.message ?? 'This verification link is invalid or expired.');
        }
      })
      .catch(() => {
        setStatus('error');
        setMessage('Could not reach Sika API to verify your email.');
      });
  }, [token]);

  return (
    <main className="min-h-screen flex items-center justify-center p-6" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <SikaCard className="max-w-md w-full space-y-4 text-center">
        <p className="text-xs font-bold tracking-widest uppercase" style={{ color: '#0F3D2E' }}>
          Sika Email Verification
        </p>
        <h1 className="text-2xl font-bold">
          {status === 'ok' ? 'Email verified' : status === 'error' ? 'Verification failed' : 'Checking link'}
        </h1>
        <p className="text-sm opacity-85">{message}</p>
        <Link
          href="/dashboard"
          className="inline-flex items-center justify-center min-h-[44px] px-5 rounded-xl font-semibold text-sm text-white"
          style={{ backgroundColor: '#0F3D2E' }}
        >
          Go to Sika Dashboard
        </Link>
      </SikaCard>
    </main>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={<div className="min-h-screen" style={{ backgroundColor: '#F3EBDD' }} />}>
      <VerifyEmailInner />
    </Suspense>
  );
}
