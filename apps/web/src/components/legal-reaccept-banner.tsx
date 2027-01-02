'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { SikaButton } from '@sika/ui';
import { bffFetch } from '@/lib/browser-api';

export function LegalReacceptBanner() {
  const [status, setStatus] = useState<{
    needsReaccept: boolean;
    currentVersions: { terms: string; privacy: string };
  } | null>(null);

  useEffect(() => {
    bffFetch<NonNullable<typeof status>>('/api/proxy/auth/legal-status').then((res) => {
      if (res.ok && res.data?.needsReaccept) setStatus(res.data);
    });
  }, []);

  if (!status?.needsReaccept) return null;

  return (
    <div
      role="region"
      aria-label="Updated legal terms"
      className="w-full px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-2 text-xs"
      style={{ backgroundColor: '#FBF7F0', borderColor: '#DDD2BE', color: '#14201B' }}
    >
      <span>
        We updated our{' '}
        <Link href="/terms" className="underline font-semibold">Terms ({status.currentVersions.terms})</Link>
        {' '}and{' '}
        <Link href="/privacy" className="underline font-semibold">Privacy Policy ({status.currentVersions.privacy})</Link>.
      </span>
      <SikaButton
        type="button"
        onClick={async () => {
          const r = await bffFetch('/api/proxy/auth/legal-accept', { method: 'POST', body: JSON.stringify({}) });
          if (r.ok) setStatus(null);
        }}
      >
        Accept updated terms
      </SikaButton>
    </div>
  );
}
