'use client';

import { useState } from 'react';
import Link from 'next/link';
import { KenteStripe, SikaButton, SikaCard } from '@sika/ui';
import { SIKA_COMPANY } from '@/config/company';
import { SikaFooter } from '@/components/sika-footer';

export default function ContactPage() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [website, setWebsite] = useState(''); // honeypot
  const [startedAt] = useState(() => Date.now());
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setStatus('');
    const res = await fetch('/api/contact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email, message, website, startedAt }),
    });
    const data = (await res.json()) as { ok?: boolean; message?: string };
    if (!res.ok) {
      setError(data.message ?? 'Could not send message.');
      return;
    }
    setStatus('Medaase! Your message has been received.');
    setName('');
    setEmail('');
    setMessage('');
  }

  return (
    <div className="min-h-[100dvh] flex flex-col" style={{ backgroundColor: '#F3EBDD', color: '#14201B' }}>
      <KenteStripe />
      <main className="flex-1 max-w-xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        <Link href="/" className="text-sm font-semibold underline inline-flex items-center min-h-[44px]">
          ← Back to Sika
        </Link>
        <h1 className="text-3xl font-bold">Contact Sika</h1>
        {(SIKA_COMPANY.address ||
          SIKA_COMPANY.supportEmail ||
          SIKA_COMPANY.supportPhone ||
          SIKA_COMPANY.supportHours) && (
          <SikaCard className="text-sm space-y-1.5">
            {SIKA_COMPANY.address && (
              <p><strong>Business address:</strong> {SIKA_COMPANY.address}</p>
            )}
            {SIKA_COMPANY.supportEmail && (
              <p><strong>Support email:</strong> {SIKA_COMPANY.supportEmail}</p>
            )}
            {SIKA_COMPANY.supportPhone && (
              <p><strong>Phone:</strong> {SIKA_COMPANY.supportPhone}</p>
            )}
            {SIKA_COMPANY.supportHours && (
              <p><strong>Hours:</strong> {SIKA_COMPANY.supportHours}</p>
            )}
          </SikaCard>
        )}
        <SikaCard>
          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Honeypot field hidden from humans */}
            <div className="hidden" aria-hidden="true">
              <label htmlFor="website">Website</label>
              <input
                id="website"
                name="website"
                tabIndex={-1}
                autoComplete="off"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="contact-name" className="block text-sm font-semibold mb-1">
                Full name
              </label>
              <input
                id="contact-name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
              />
            </div>
            <div>
              <label htmlFor="contact-email" className="block text-sm font-semibold mb-1">
                Email
              </label>
              <input
                id="contact-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl border bg-white"
              />
            </div>
            <div>
              <label htmlFor="contact-message" className="block text-sm font-semibold mb-1">
                How can we help?
              </label>
              <textarea
                id="contact-message"
                required
                rows={4}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                className="w-full p-3 rounded-xl border bg-white"
              />
            </div>
            {error && (
              <div role="alert" className="p-3 rounded-xl text-sm font-medium" style={{ backgroundColor: '#B4442B', color: '#F3EBDD' }}>
                {error}
              </div>
            )}
            {status && (
              <div role="status" className="p-3 rounded-xl text-sm font-medium" style={{ backgroundColor: '#0F3D2E', color: '#F3EBDD' }}>
                {status}
              </div>
            )}
            <SikaButton type="submit">Send Message</SikaButton>
          </form>
        </SikaCard>
      </main>
      <SikaFooter />
    </div>
  );
}
