'use client';

import { useEffect, useState } from 'react';
import { SikaButton, SikaCard } from '@sika/ui';
import { useDashboard } from '@/components/dashboard-context';
import { bffFetch } from '@/lib/browser-api';

interface ApiKeyRow {
  id: string;
  name: string;
  livemode: boolean;
  publicKey: string;
  secretMasked: string;
  revokedAt: string | null;
}

interface WebhookEndpointRow {
  id: string;
  url: string;
  livemode: boolean;
  enabled: boolean;
}

interface EventRow {
  id: string;
  type: string;
  created_at: string;
}

export default function DevelopersPage() {
  const { org, livemode } = useDashboard();
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [endpoints, setEndpoints] = useState<WebhookEndpointRow[]>([]);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [hookUrl, setHookUrl] = useState('');
  const [error, setError] = useState('');

  async function loadAll() {
    if (!org) return;
    const [kRes, wRes, eRes] = await Promise.all([
      bffFetch<ApiKeyRow[]>(`/api/proxy/organizations/${org.id}/api-keys`),
      bffFetch<WebhookEndpointRow[]>(`/api/proxy/organizations/${org.id}/webhook-endpoints`),
      bffFetch<EventRow[]>(`/api/proxy/organizations/${org.id}/events?livemode=${livemode}`),
    ]);
    if (kRes.ok && Array.isArray(kRes.data)) setKeys(kRes.data);
    if (wRes.ok && Array.isArray(wRes.data)) setEndpoints(wRes.data);
    if (eRes.ok && Array.isArray(eRes.data)) setEvents(eRes.data);
  }

  useEffect(() => {
    void loadAll();
  }, [org, livemode]);

  async function handleCreateKey() {
    if (!org) return;
    setError('');
    setCopied(false);
    const res = await bffFetch<{ secretKey?: string; message?: string }>(
      `/api/proxy/organizations/${org.id}/api-keys`,
      {
        method: 'POST',
        body: JSON.stringify({ name: livemode ? 'Live Key' : 'Test Key', livemode }),
      },
    );
    if (!res.ok) {
      setError(res.data?.message ?? 'Could not create API key');
      return;
    }
    setNewSecret(res.data.secretKey ?? null);
    await loadAll();
  }

  async function handleRevoke(keyId: string) {
    if (!org) return;
    await bffFetch(`/api/proxy/organizations/${org.id}/api-keys/${keyId}/revoke`, {
      method: 'POST',
    });
    await loadAll();
  }

  async function handleAddWebhook(e: React.FormEvent) {
    e.preventDefault();
    if (!org) return;
    setError('');
    const res = await bffFetch<{ message?: string }>(
      `/api/proxy/organizations/${org.id}/webhook-endpoints`,
      {
        method: 'POST',
        body: JSON.stringify({ url: hookUrl, livemode }),
      },
    );
    if (!res.ok) {
      setError(res.data?.message ?? 'Could not add webhook endpoint');
      return;
    }
    setHookUrl('');
    await loadAll();
  }

  async function handleResend(eventId: string) {
    if (!org) return;
    await bffFetch(`/api/proxy/organizations/${org.id}/events/${eventId}/resend`, {
      method: 'POST',
    });
  }

  async function handleSendTestWebhook(endpointId: string) {
    if (!org) return;
    setError('');
    const res = await bffFetch<{ message?: string }>(
      `/api/proxy/organizations/${org.id}/webhook-endpoints/${endpointId}/test`,
      { method: 'POST' },
    );
    if (!res.ok) {
      setError(res.data?.message ?? 'Could not send test webhook');
      return;
    }
    await loadAll();
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">API Keys & Webhooks</h1>

      {error && (
        <div role="alert" className="p-3 rounded-xl text-sm font-medium" style={{ backgroundColor: '#B4442B', color: '#F3EBDD' }}>
          {error}
        </div>
      )}

      {newSecret && (
        <SikaCard className="border-2" data-testid="one-time-secret-box">
          <p className="text-sm font-bold" style={{ color: '#0F3D2E' }}>
            Copy your secret key now — it will never be shown again!
          </p>
          <div className="mt-2 flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
            <code
              data-testid="one-time-secret-value"
              className="flex-1 p-2.5 rounded-xl bg-white border font-mono text-xs break-all"
            >
              {newSecret}
            </code>
            <SikaButton
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(newSecret);
                setCopied(true);
              }}
            >
              {copied ? 'Copied!' : 'Copy secret'}
            </SikaButton>
          </div>
        </SikaCard>
      )}

      <SikaCard className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-lg font-bold">API Keys</h2>
          <SikaButton type="button" onClick={handleCreateKey}>
            Create {livemode ? 'Live' : 'Test'} API Key
          </SikaButton>
        </div>

        {keys.length === 0 ? (
          <p className="text-sm opacity-70">No API keys yet.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {keys.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 last:border-b-0" style={{ borderColor: '#DDD2BE' }}>
                <div>
                  <strong>{k.name}</strong> · <code className="font-mono text-xs">{k.publicKey}</code> ·{' '}
                  <code className="font-mono text-xs">{k.secretMasked}</code>
                </div>
                {k.revokedAt ? (
                  <span className="text-xs font-semibold opacity-60">Revoked</span>
                ) : (
                  <SikaButton variant="danger" type="button" onClick={() => handleRevoke(k.id)}>
                    Revoke
                  </SikaButton>
                )}
              </li>
            ))}
          </ul>
        )}
      </SikaCard>

      <SikaCard className="space-y-4">
        <h2 className="text-lg font-bold">Webhooks</h2>
        <form onSubmit={handleAddWebhook} className="flex flex-col sm:flex-row gap-3">
          <input
            required
            type="url"
            placeholder="https://merchant.example.com/webhooks/sika"
            value={hookUrl}
            onChange={(e) => setHookUrl(e.target.value)}
            className="flex-1 min-h-[44px] px-3 rounded-xl border bg-white"
          />
          <SikaButton type="submit">Add Endpoint</SikaButton>
        </form>
        <ul className="space-y-2 text-sm">
          {endpoints.map((ep) => (
            <li key={ep.id} className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs border-b pb-2 last:border-b-0" style={{ borderColor: '#DDD2BE' }}>
              <span>
                {ep.url} ({ep.livemode ? 'live' : 'test'})
              </span>
              <SikaButton
                variant="secondary"
                type="button"
                onClick={() => handleSendTestWebhook(ep.id)}
              >
                Send test webhook
              </SikaButton>
            </li>
          ))}
        </ul>

        <h3 className="text-sm font-bold pt-2">Recent Events</h3>
        <ul className="space-y-2 text-sm">
          {events.map((ev) => (
            <li key={ev.id} className="flex items-center justify-between border-b pb-2 last:border-b-0" style={{ borderColor: '#DDD2BE' }}>
              <span className="font-mono text-xs">{ev.type}</span>
              <SikaButton variant="secondary" type="button" onClick={() => handleResend(ev.id)}>
                Resend
              </SikaButton>
            </li>
          ))}
        </ul>
      </SikaCard>
    </div>
  );
}
