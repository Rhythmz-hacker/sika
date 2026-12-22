'use client';

import { useEffect, useState } from 'react';
import { SikaButton, SikaCard } from '@sika/ui';
import { useDashboard } from '@/components/dashboard-context';
import { bffFetch } from '@/lib/browser-api';

interface TeamResponse {
  members: Array<{
    user_id: string;
    full_name: string;
    email: string | null;
    phone_e164: string | null;
    role: string;
  }>;
  invites: Array<{
    id: string;
    email: string | null;
    role: string;
  }>;
}

export default function TeamPage() {
  const { org } = useDashboard();
  const [team, setTeam] = useState<TeamResponse>({ members: [], invites: [] });
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'admin' | 'developer' | 'finance' | 'viewer'>('developer');

  async function load() {
    if (!org) return;
    const res = await bffFetch<TeamResponse>(`/api/proxy/organizations/${org.id}/members`);
    if (res.ok) setTeam(res.data);
  }

  useEffect(() => {
    void load();
  }, [org]);

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!org) return;
    await bffFetch(`/api/proxy/organizations/${org.id}/members/invite`, {
      method: 'POST',
      body: JSON.stringify({ email, role }),
    });
    setEmail('');
    await load();
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Team Members</h1>
      <SikaCard>
        <form onSubmit={handleInvite} className="flex flex-col sm:flex-row gap-3">
          <input
            required
            type="email"
            placeholder="teammate@company.gh"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="flex-1 min-h-[44px] px-3 rounded-xl border bg-white"
          />
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as 'admin' | 'developer' | 'finance' | 'viewer')}
            className="min-h-[44px] px-3 rounded-xl border bg-white"
          >
            <option value="developer">Developer</option>
            <option value="finance">Finance</option>
            <option value="admin">Admin</option>
            <option value="viewer">Viewer</option>
          </select>
          <SikaButton type="submit">Send Invite</SikaButton>
        </form>
      </SikaCard>

      <SikaCard>
        <ul className="space-y-2 text-sm">
          {team.members.map((m) => (
            <li key={m.user_id} className="flex justify-between border-b pb-2 last:border-b-0" style={{ borderColor: '#DDD2BE' }}>
              <span>
                <strong>{m.full_name}</strong> ({m.email ?? m.phone_e164})
              </span>
              <span className="uppercase font-semibold text-xs">{m.role}</span>
            </li>
          ))}
        </ul>
      </SikaCard>
    </div>
  );
}
