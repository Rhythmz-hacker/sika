'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { AdinkraDiamond, KenteStripe, TestModeBanner } from '@sika/ui';
import { DashboardProvider, useDashboard } from '@/components/dashboard-context';
import { bffFetch } from '@/lib/browser-api';

const NAV_ITEMS = [
  { href: '/dashboard', label: 'Overview' },
  { href: '/dashboard/activate', label: 'Activate Account' },
  { href: '/dashboard/payments', label: 'Payments' },
  { href: '/dashboard/payouts', label: 'Payouts' },
  { href: '/dashboard/payment-links', label: 'Payment Links' },
  { href: '/dashboard/developers', label: 'API & Webhooks' },
  { href: '/dashboard/team', label: 'Team' },
  { href: '/dashboard/settings/security', label: 'Security' },
];

function DashboardShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { org, livemode, setLivemode, loading } = useDashboard();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  async function handleLogout() {
    await bffFetch('/api/auth/logout', { method: 'POST' });
    router.replace('/login?reason=signed_out');
  }

  if (loading || !org) {
    return <div className="min-h-screen" style={{ backgroundColor: '#F3EBDD' }} />;
  }

  return (
    <div className="min-h-screen flex flex-col">
      <KenteStripe />
      <TestModeBanner livemode={livemode} />

      <header
        className="border-b px-4 sm:px-6 py-3 flex items-center justify-between gap-4"
        style={{ backgroundColor: '#FBF7F0', borderColor: '#DDD2BE' }}
      >
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setMobileNavOpen((v) => !v)}
            aria-label="Toggle navigation"
            className="lg:hidden min-h-[44px] min-w-[44px] rounded-xl border flex items-center justify-center font-bold"
            style={{ borderColor: '#DDD2BE' }}
          >
            ☰
          </button>
          <Link
            href="/dashboard"
            className="flex items-center gap-2 text-xl font-bold"
            style={{ color: '#0F3D2E' }}
          >
            <AdinkraDiamond size={20} />
            <span>Sika</span>
          </Link>
          {org && (
            <span className="text-sm font-medium opacity-75 hidden sm:inline">
              · {org.displayName} ({org.publicId})
            </span>
          )}
        </div>

        <div className="flex items-center gap-3">
          {org?.type === 'developer' || org?.memberRole === 'developer' ? (
            <Link
              href="/console"
              className="min-h-[44px] px-3 rounded-xl text-xs font-bold border flex items-center"
              style={{ borderColor: '#CBBCA2', color: '#23305C' }}
            >
              Developer Console
            </Link>
          ) : null}
          {org?.status === 'live' && (
            <button
              type="button"
              onClick={() => setLivemode(!livemode)}
              className="min-h-[44px] px-3 rounded-xl text-xs font-bold border cursor-pointer"
              style={{
                backgroundColor: livemode ? '#0F3D2E' : '#E2A72E',
                color: livemode ? '#F3EBDD' : '#14201B',
                borderColor: '#CBBCA2',
              }}
            >
              {livemode ? 'LIVE MODE' : 'TEST MODE'}
            </button>
          )}
          <button
            type="button"
            onClick={handleLogout}
            className="min-h-[44px] px-4 rounded-xl text-sm font-semibold border cursor-pointer"
            style={{ borderColor: '#CBBCA2' }}
          >
            Sign out
          </button>
        </div>
      </header>

      <div className="flex-1 max-w-7xl w-full mx-auto flex flex-col lg:flex-row gap-6 px-4 sm:px-6 py-6">
        <aside
          className={`${mobileNavOpen ? 'block' : 'hidden'} lg:block w-full lg:w-56 shrink-0`}
        >
          <nav aria-label="Dashboard" className="flex flex-col gap-1.5">
            {NAV_ITEMS.map((item) => {
              const active =
                item.href === '/dashboard'
                  ? pathname === '/dashboard'
                  : pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileNavOpen(false)}
                  className="min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-semibold flex items-center"
                  style={{
                    backgroundColor: active ? '#0F3D2E' : 'transparent',
                    color: active ? '#F3EBDD' : '#14201B',
                  }}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </aside>

        <main className="flex-1 min-w-0">
          {loading && !org ? (
            <div className="p-8 text-sm opacity-75">Loading your merchant workspace...</div>
          ) : !org ? (
            <div className="p-8 space-y-3">
              <p className="font-semibold">No organization found for this account.</p>
              <Link href="/signup" className="underline font-semibold" style={{ color: '#0F3D2E' }}>
                Complete 4-step onboarding
              </Link>
            </div>
          ) : (
            children
          )}
        </main>
      </div>
    </div>
  );
}

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <DashboardProvider>
      <DashboardShell>{children}</DashboardShell>
    </DashboardProvider>
  );
}
