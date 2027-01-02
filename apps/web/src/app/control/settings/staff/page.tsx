'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { AdinkraDiamond, KenteStripe, SikaButton, SikaCard } from '@sika/ui';
import { bffFetch } from '@/lib/browser-api';
import { computeRolePreview, STAFF_ROLE_DEFS, type StaffRoleId } from '@/lib/control-permissions';

interface StaffRow {
  id: string;
  fullName: string;
  email: string;
  phoneE164: string | null;
  roles: string[];
  status: 'invited' | 'active' | 'deactivated';
  lastLoginAt: string | null;
  activeSessions: number;
  pendingInvite: { id: string; status: string; expiresAt: string } | null;
}

interface RoleRequestRow {
  id: string;
  target_user_id: string;
  target_name: string;
  requester_name: string;
  requested_roles: string[];
  reason: string;
}

export default function ControlStaffSettingsPage() {
  const [authorized, setAuthorized] = useState<boolean | null>(null);
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [pendingReqs, setPendingReqs] = useState<RoleRequestRow[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inviteLinkOnce, setInviteLinkOnce] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Add staff form
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [selectedRoles, setSelectedRoles] = useState<StaffRoleId[]>(['finance']);
  const [reason, setReason] = useState('');

  // Inline edit roles
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRoles, setEditRoles] = useState<StaffRoleId[]>([]);

  async function load() {
    setError(null);
    const meRes = await bffFetch<{ platformRole: string; platformRoles?: string[] }>('/api/proxy/control/me');
    const roles = meRes.ok ? (meRes.data.platformRoles ?? [meRes.data.platformRole]) : [];
    if (!meRes.ok || !roles.includes('super_admin')) {
      setAuthorized(false);
      return;
    }
    setAuthorized(true);
    const res = await bffFetch<{ staff: StaffRow[]; pendingRoleRequests: RoleRequestRow[] }>(
      '/api/proxy/control/settings/staff',
    );
    if (res.ok) {
      setStaff(res.data.staff);
      setPendingReqs(res.data.pendingRoleRequests);
    } else {
      setError((res.data as { message?: string })?.message ?? 'Failed to load staff list');
    }
  }

  useEffect(() => {
    void load();
  }, []);

  function toggleRole(list: StaffRoleId[], setList: (next: StaffRoleId[]) => void, id: StaffRoleId) {
    setList(list.includes(id) ? list.filter((r) => r !== id) : [...list, id]);
  }

  async function handleInvite(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setInviteLinkOnce(null);
    setCopied(false);

    const res = await bffFetch<{
      email: string;
      inviteLink?: string;
      requiresSecondSuperAdminApproval?: boolean;
      message?: string;
    }>('/api/proxy/control/settings/staff/invite', {
      method: 'POST',
      body: JSON.stringify({ fullName, email, phone, roles: selectedRoles, reason }),
    });
    if (!res.ok) {
      setError(res.data?.message ?? 'Failed to invite staff member');
      return;
    }

    if (res.data.inviteLink) {
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      setInviteLinkOnce(`${origin}${res.data.inviteLink}`);
    }
    setNotice(
      res.data.requiresSecondSuperAdminApproval
        ? `Invited ${res.data.email}. Super admin role queued for a second super admin's approval.`
        : `Invited ${res.data.email}.`,
    );
    setFullName('');
    setEmail('');
    setPhone('');
    setReason('');
    void load();
  }

  async function runRowAction(url: string, body: Record<string, unknown>, successMsg: string, method = 'POST') {
    setError(null);
    setNotice(null);
    const res = await bffFetch<{ message?: string; inviteLink?: string }>(url, {
      method,
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      setError(res.data?.message ?? 'Action failed');
      return;
    }
    if (res.data.inviteLink) {
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      setInviteLinkOnce(`${origin}${res.data.inviteLink}`);
    }
    setNotice(successMsg);
    setEditingId(null);
    void load();
  }

  const preview = computeRolePreview(selectedRoles);

  if (authorized === false) {
    return (
      <div className="min-h-screen flex flex-col" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
        <KenteStripe />
        <main className="flex-1 flex items-center justify-center p-6">
          <SikaCard>
            <div className="max-w-md space-y-3 text-center">
              <h1 className="text-2xl font-bold" style={{ color: '#B4442B' }}>
                You don&apos;t have access to this
              </h1>
              <p className="text-sm opacity-80">
                Staff &amp; roles management is restricted to Super admins.
              </p>
              <Link
                href="/control"
                className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl text-sm font-bold"
                style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}
              >
                Back to Sika Control
              </Link>
            </div>
          </SikaCard>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <KenteStripe />
      <header className="px-4 sm:px-6 py-3 flex items-center justify-between" style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}>
        <Link href="/control" className="flex items-center gap-2 font-bold text-lg">
          <AdinkraDiamond size={20} />
          <span>SIKA CONTROL · Staff &amp; Roles</span>
        </Link>
        <Link href="/control" className="min-h-[44px] px-3 rounded-xl border border-white/30 flex items-center text-xs font-bold">
          Back to Control
        </Link>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto p-4 sm:p-6 space-y-6">
        {notice && <div className="p-3 rounded-xl text-sm bg-[#0F3D2E]/10 text-[#0F3D2E] font-medium">{notice}</div>}
        {error && <div role="alert" className="p-3 rounded-xl text-sm bg-[#B4442B]/10 text-[#B4442B] font-medium">{error}</div>}

        {inviteLinkOnce && (
          <SikaCard>
            <div className="space-y-2">
              <p className="text-sm font-bold" style={{ color: '#0F3D2E' }}>
                Staging Invite Link (shown once — copy now)
              </p>
              <div className="flex flex-wrap gap-2 items-center">
                <input
                  readOnly
                  aria-label="Invite link"
                  value={inviteLinkOnce}
                  className="flex-1 min-h-[44px] px-3 rounded-xl border bg-white text-xs font-mono"
                  style={{ borderColor: '#DDD2BE' }}
                />
                <SikaButton
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(inviteLinkOnce);
                    setCopied(true);
                  }}
                >
                  {copied ? 'Copied' : 'Copy'}
                </SikaButton>
              </div>
            </div>
          </SikaCard>
        )}

        {/* Add Staff Member Form */}
        <SikaCard>
          <h1 className="text-xl font-bold mb-3">Add staff member</h1>
          <form onSubmit={handleInvite} className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="space-y-3">
              <div>
                <label htmlFor="staff-name" className="block text-xs font-semibold mb-1">Full name</label>
                <input id="staff-name" required value={fullName} onChange={(e) => setFullName(e.target.value)} className="w-full min-h-[44px] px-3 rounded-xl border bg-white text-sm" style={{ borderColor: '#DDD2BE' }} />
              </div>
              <div>
                <label htmlFor="staff-email" className="block text-xs font-semibold mb-1">Work email</label>
                <input id="staff-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="w-full min-h-[44px] px-3 rounded-xl border bg-white text-sm" style={{ borderColor: '#DDD2BE' }} />
              </div>
              <div>
                <label htmlFor="staff-phone" className="block text-xs font-semibold mb-1">Ghana phone number</label>
                <input id="staff-phone" required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="024XXXXXXX" className="w-full min-h-[44px] px-3 rounded-xl border bg-white text-sm" style={{ borderColor: '#DDD2BE' }} />
              </div>
              <div>
                <label htmlFor="staff-reason" className="block text-xs font-semibold mb-1">Reason</label>
                <input id="staff-reason" required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. New finance hire" className="w-full min-h-[44px] px-3 rounded-xl border bg-white text-sm" style={{ borderColor: '#DDD2BE' }} />
              </div>
              <SikaButton type="submit">Send staff invite</SikaButton>
            </div>

            <div className="space-y-3">
              <p className="text-xs font-semibold">Roles (permissions add up)</p>
              <div className="space-y-2">
                {STAFF_ROLE_DEFS.map((r) => (
                  <label key={r.id} className="flex items-start gap-2.5 p-2.5 rounded-xl border bg-white/70 cursor-pointer text-xs" style={{ borderColor: '#E5DAC6' }}>
                    <input
                      type="checkbox"
                      checked={selectedRoles.includes(r.id)}
                      onChange={() => toggleRole(selectedRoles, setSelectedRoles, r.id)}
                      className="mt-0.5 min-w-[18px] min-h-[18px]"
                    />
                    <span>
                      <strong className="block">{r.label}</strong>
                      <span className="opacity-75">{r.summary}</span>
                    </span>
                  </label>
                ))}
              </div>

              <div className="p-3 rounded-xl border bg-white text-xs space-y-2" style={{ borderColor: '#DDD2BE' }}>
                <p className="font-bold text-[#0F3D2E]">Can do</p>
                <ul className="list-disc pl-4 space-y-0.5">
                  {preview.canDo.map((c) => <li key={c}>{c}</li>)}
                </ul>
                <p className="font-bold text-[#B4442B] pt-1">Can&apos;t do</p>
                <ul className="list-disc pl-4 space-y-0.5">
                  {preview.cantDo.map((c) => <li key={c}>{c}</li>)}
                </ul>
              </div>
            </div>
          </form>
        </SikaCard>

        {pendingReqs.length > 0 && (
          <SikaCard>
            <h2 className="text-lg font-bold mb-2">Pending Super Admin Approvals ({pendingReqs.length})</h2>
            <div className="space-y-2">
              {pendingReqs.map((r) => (
                <div key={r.id} className="p-3 rounded-xl border bg-white/70 flex flex-wrap items-center justify-between gap-2 text-xs" style={{ borderColor: '#E5DAC6' }}>
                  <span>
                    <strong>{r.target_name}</strong> → {r.requested_roles.join(', ')} · by {r.requester_name} ({r.reason})
                  </span>
                  <div className="flex gap-2">
                    <SikaButton type="button" onClick={() => runRowAction(`/api/proxy/control/settings/staff/role-requests/${r.id}/decide`, { decision: 'approved', reason: 'Verified by second super admin' }, 'Role request approved.')}>Approve</SikaButton>
                    <button type="button" onClick={() => runRowAction(`/api/proxy/control/settings/staff/role-requests/${r.id}/decide`, { decision: 'rejected', reason: 'Rejected by second super admin' }, 'Role request rejected.')} className="min-h-[44px] px-3 rounded-xl border text-xs font-bold text-[#B4442B] cursor-pointer" style={{ borderColor: '#B4442B' }}>Reject</button>
                  </div>
                </div>
              ))}
            </div>
          </SikaCard>
        )}

        {/* Staff List */}
        <SikaCard>
          <h2 className="text-lg font-bold mb-3">Staff Members ({staff.length})</h2>
          <div className="space-y-3">
            {staff.map((s) => (
              <div key={s.id} className="p-3 rounded-xl border bg-white/70 space-y-2 text-xs" style={{ borderColor: '#E5DAC6' }}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <strong className="text-sm">{s.fullName}</strong> · {s.email} · {s.phoneE164 ?? '—'}
                    <div className="opacity-75 mt-0.5">
                      Roles: <strong>{s.roles.join(', ') || 'none'}</strong> · Status: <strong>{s.status}</strong> · Active sessions: {s.activeSessions} · Last sign-in: {s.lastLoginAt ? new Date(s.lastLoginAt).toLocaleString() : 'Never'}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => { setEditingId(editingId === s.id ? null : s.id); setEditRoles(s.roles as StaffRoleId[]); }} className="min-h-[44px] px-3 rounded-xl border font-semibold cursor-pointer" style={{ borderColor: '#DDD2BE' }}>
                      Change roles
                    </button>
                    {s.status !== 'deactivated' ? (
                      <button type="button" onClick={() => { const r = window.prompt('Reason for deactivation?') ?? ''; if (r.trim()) void runRowAction(`/api/proxy/control/settings/staff/${s.id}/deactivate`, { reason: r }, 'Staff deactivated.'); }} className="min-h-[44px] px-3 rounded-xl border font-semibold text-[#B4442B] cursor-pointer" style={{ borderColor: '#B4442B' }}>
                        Deactivate
                      </button>
                    ) : (
                      <button type="button" onClick={() => { const r = window.prompt('Reason for reactivation?') ?? ''; if (r.trim()) void runRowAction(`/api/proxy/control/settings/staff/${s.id}/reactivate`, { reason: r }, 'Staff reactivated.'); }} className="min-h-[44px] px-3 rounded-xl border font-semibold text-[#0F3D2E] cursor-pointer" style={{ borderColor: '#0F3D2E' }}>
                        Reactivate
                      </button>
                    )}
                    <button type="button" onClick={() => { const r = window.prompt('Reason for force sign-out?') ?? ''; if (r.trim()) void runRowAction(`/api/proxy/control/settings/staff/${s.id}/force-signout`, { reason: r }, 'Signed out all sessions.'); }} className="min-h-[44px] px-3 rounded-xl border font-semibold cursor-pointer" style={{ borderColor: '#DDD2BE' }}>
                      Force sign-out
                    </button>
                    {s.pendingInvite && (
                      <>
                        <button type="button" onClick={() => { const r = window.prompt('Reason for resending invite?') ?? ''; if (r.trim()) void runRowAction(`/api/proxy/control/settings/staff/invites/${s.pendingInvite!.id}/resend`, { reason: r }, 'Invite resent.'); }} className="min-h-[44px] px-3 rounded-xl border font-semibold cursor-pointer" style={{ borderColor: '#DDD2BE' }}>
                          Resend invite
                        </button>
                        <button type="button" onClick={() => { const r = window.prompt('Reason for cancelling invite?') ?? ''; if (r.trim()) void runRowAction(`/api/proxy/control/settings/staff/invites/${s.pendingInvite!.id}/cancel`, { reason: r }, 'Invite cancelled.'); }} className="min-h-[44px] px-3 rounded-xl border font-semibold text-[#B4442B] cursor-pointer" style={{ borderColor: '#B4442B' }}>
                          Cancel invite
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {editingId === s.id && (
                  <div className="pt-2 border-t flex flex-wrap items-center gap-3" style={{ borderColor: '#DDD2BE' }}>
                    {STAFF_ROLE_DEFS.map((r) => (
                      <label key={r.id} className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={editRoles.includes(r.id)}
                          onChange={() => toggleRole(editRoles, setEditRoles, r.id)}
                        />
                        <span>{r.label}</span>
                      </label>
                    ))}
                    <SikaButton
                      type="button"
                      onClick={() => {
                        const r = window.prompt('Reason for role change?') ?? '';
                        if (r.trim()) {
                          void runRowAction(
                            `/api/proxy/control/settings/staff/${s.id}/roles`,
                            { roles: editRoles, reason: r },
                            'Staff roles updated.',
                            'PATCH',
                          );
                        }
                      }}
                    >
                      Save roles
                    </SikaButton>
                  </div>
                )}
              </div>
            ))}
          </div>
        </SikaCard>
      </main>
    </div>
  );
}
