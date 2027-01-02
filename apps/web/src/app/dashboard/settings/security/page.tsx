'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { SikaButton, SikaCard } from '@sika/ui';
import { bffFetch } from '@/lib/browser-api';

interface SessionRow {
  id: string;
  deviceName: string;
  platform: string;
  locationApprox: string;
  sessionKind: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

export default function SecuritySettingsPage() {
  const router = useRouter();
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [changingPw, setChangingPw] = useState(false);

  async function loadSessions() {
    setLoading(true);
    try {
      const res = await bffFetch<SessionRow[]>('/api/proxy/auth/sessions');
      if (res.status === 401) {
        router.push('/login?reason=session_ended');
        return;
      }
      if (res.ok && Array.isArray(res.data)) {
        setSessions(res.data);
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadSessions();
  }, []);

  async function revokeOne(id: string) {
    setError('');
    setMessage('');
    const res = await bffFetch(`/api/proxy/auth/sessions/${id}`, { method: 'DELETE' });
    if (res.status === 401) {
      router.push('/login?reason=session_ended');
      return;
    }
    if (!res.ok) {
      setError('Could not sign out that session.');
      return;
    }
    setMessage('Device signed out and un-trusted.');
    await loadSessions();
  }

  async function signOutAllOtherDevices() {
    setError('');
    setMessage('');
    const others = sessions.filter((s) => !s.isCurrent);
    for (const s of others) {
      await bffFetch(`/api/proxy/auth/sessions/${s.id}`, { method: 'DELETE' });
    }
    setMessage(
      others.length > 0
        ? `Signed out ${others.length} other device(s).`
        : 'No other active devices to sign out.',
    );
    await loadSessions();
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setMessage('');
    setChangingPw(true);
    try {
      const res = await bffFetch<{ message?: string }>('/api/proxy/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      if (!res.ok) {
        setError(res.data?.message ?? 'Could not change password');
        return;
      }
      await bffFetch('/api/auth/logout', { method: 'POST' });
      router.push('/login?reason=password_changed');
    } finally {
      setChangingPw(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold" style={{ color: '#0F3D2E' }}>
            Settings · Security
          </h1>
          <p className="text-sm opacity-75">
            Manage active sessions, untrust lost devices, or update your password.
          </p>
        </div>
        <SikaButton
          type="button"
          variant="secondary"
          onClick={() => void signOutAllOtherDevices()}
          disabled={loading}
        >
          Sign out of all other devices
        </SikaButton>
      </div>

      {message && (
        <div
          role="status"
          className="p-3 rounded-xl text-sm font-medium"
          style={{ backgroundColor: '#E5EFEA', color: '#0F3D2E' }}
        >
          {message}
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
        <h2 className="text-lg font-bold mb-4">Active sessions</h2>
        {loading ? (
          <p className="text-sm opacity-70">Loading active sessions...</p>
        ) : sessions.length === 0 ? (
          <p className="text-sm opacity-70">No active sessions found.</p>
        ) : (
          <div className="divide-y" style={{ borderColor: '#E5DAC6' }}>
            {sessions.map((s) => (
              <div
                key={s.id}
                data-testid={`session-row-${s.id}`}
                className="py-3 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2 font-semibold text-sm">
                    <span>{s.deviceName}</span>
                    <span
                      className="text-xs px-2 py-0.5 rounded-full uppercase"
                      style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}
                    >
                      {s.platform}
                    </span>
                    {s.isCurrent && (
                      <span
                        className="text-xs px-2 py-0.5 rounded-full font-bold"
                        style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}
                      >
                        Current
                      </span>
                    )}
                  </div>
                  <div className="text-xs opacity-75">
                    {s.locationApprox} · Created {new Date(s.createdAt).toLocaleString()} · Last
                    active {new Date(s.lastActiveAt).toLocaleString()}
                  </div>
                </div>
                {!s.isCurrent && (
                  <button
                    type="button"
                    onClick={() => void revokeOne(s.id)}
                    className="min-h-[44px] px-4 rounded-xl text-sm font-semibold border cursor-pointer"
                    style={{ borderColor: '#B4442B', color: '#B4442B' }}
                  >
                    Sign out
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </SikaCard>

      <SikaCard>
        <h2 className="text-lg font-bold mb-3">Change password</h2>
        <p className="text-xs opacity-75 mb-4">
          Changing your password signs out all active sessions across all devices.
        </p>
        <form onSubmit={handleChangePassword} className="space-y-4 max-w-md">
          <div>
            <label htmlFor="currentPassword" className="block text-sm font-medium mb-1">
              Current password
            </label>
            <input
              id="currentPassword"
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
              style={{ borderColor: '#CBBCA2' }}
            />
          </div>
          <div>
            <label htmlFor="newPassword" className="block text-sm font-medium mb-1">
              New password (min 8 characters)
            </label>
            <input
              id="newPassword"
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
              style={{ borderColor: '#CBBCA2' }}
            />
          </div>
          <SikaButton type="submit" disabled={changingPw}>
            {changingPw ? 'Updating...' : 'Change password'}
          </SikaButton>
        </form>
      </SikaCard>
    </div>
  );
}
