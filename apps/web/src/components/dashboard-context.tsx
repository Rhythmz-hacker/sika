'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { bffFetch } from '@/lib/browser-api';

export interface OrgItem {
  id: string;
  publicId: string;
  type?: string;
  displayName: string;
  status: string;
  memberRole: string;
}

interface DashboardCtxValue {
  orgs: OrgItem[];
  org: OrgItem | null;
  selectOrg: (orgId: string) => void;
  livemode: boolean;
  setLivemode: (live: boolean) => void;
  loading: boolean;
  reloadOrgs: () => Promise<void>;
}

const DashboardCtx = createContext<DashboardCtxValue | null>(null);

export function DashboardProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [orgs, setOrgs] = useState<OrgItem[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(null);
  const [livemode, setLivemode] = useState(false);
  const [loading, setLoading] = useState(true);

  async function reloadOrgs() {
    setLoading(true);
    try {
      const res = await bffFetch<OrgItem[]>('/api/proxy/organizations');
      if (res.status === 401) {
        router.replace('/login?reason=session_ended');
        return;
      }
      if (res.ok && Array.isArray(res.data)) {
        setOrgs(res.data);
        const paramId =
          typeof window !== 'undefined'
            ? new URLSearchParams(window.location.search).get('orgId')
            : null;
        if (paramId && res.data.some((o) => o.id === paramId)) {
          setSelectedOrgId(paramId);
        }
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void reloadOrgs();
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        window.location.reload();
      }
    };
    window.addEventListener('pageshow', onPageShow);

    // Silently refresh access token every 12 minutes (before 15m expiry) while user is active
    const timer = setInterval(async () => {
      const res = await bffFetch('/api/auth/refresh', { method: 'POST' });
      if (res.status === 401) {
        router.replace('/login?reason=session_ended');
      }
    }, 12 * 60 * 1000);
    return () => {
      window.removeEventListener('pageshow', onPageShow);
      clearInterval(timer);
    };
  }, []);

  const defaultOrg =
    orgs.find((o) => o.type !== 'developer' && o.memberRole !== 'developer') ?? orgs[0] ?? null;
  const org = (selectedOrgId ? orgs.find((o) => o.id === selectedOrgId) : null) ?? defaultOrg;

  return (
    <DashboardCtx.Provider
      value={{
        orgs,
        org,
        selectOrg: setSelectedOrgId,
        livemode: org?.status === 'live' ? livemode : false,
        setLivemode,
        loading,
        reloadOrgs,
      }}
    >
      {children}
    </DashboardCtx.Provider>
  );
}

export function useDashboard() {
  const ctx = useContext(DashboardCtx);
  if (!ctx) throw new Error('useDashboard must be used within DashboardProvider');
  return ctx;
}
