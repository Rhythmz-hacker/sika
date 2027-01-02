'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { SikaCard } from '@sika/ui';

function UnsubscribeInner() {
  const params = useSearchParams();
  const token = params.get('token') ?? '';
  const [message, setMessage] = useState('Updating your email preferences...');

  useEffect(() => {
    if (!token) {
      setMessage('Missing unsubscribe token.');
      return;
    }
    fetch(`/api/notifications/action?action=unsubscribe&token=${encodeURIComponent(token)}`)
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as { unsubscribed?: boolean; message?: string };
        setMessage(
          res.ok && data.unsubscribed
            ? 'You have been unsubscribed from these optional emails.'
            : (data.message ?? 'Invalid or expired unsubscribe link.'),
        );
      })
      .catch(() => setMessage('Could not update preferences.'));
  }, [token]);

  return (
    <main className="min-h-screen flex items-center justify-center p-6" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <SikaCard className="max-w-md w-full text-center space-y-3">
        <h1 className="text-xl font-bold">Email Preferences</h1>
        <p className="text-sm">{message}</p>
      </SikaCard>
    </main>
  );
}

export default function UnsubscribePage() {
  return (
    <Suspense fallback={<div className="min-h-screen" style={{ backgroundColor: '#F3EBDD' }} />}>
      <UnsubscribeInner />
    </Suspense>
  );
}
