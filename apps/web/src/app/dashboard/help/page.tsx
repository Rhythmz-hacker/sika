'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { SikaButton, SikaCard } from '@sika/ui';
import { useDashboard } from '@/components/dashboard-context';
import { bffFetch } from '@/lib/browser-api';

interface HelpArticle {
  id: string;
  slug: string;
  context_key: string;
  title: string;
  summary: string;
  body: string;
}

interface TicketRow {
  id: string;
  ticket_number: string;
  category: string;
  subject: string;
  description: string;
  status: string;
  priority: string;
  sla_due_at: string;
  rating: number | null;
  payment_reference: string | null;
  created_at: string;
}

interface TicketDetail {
  ticket: TicketRow;
  messages: Array<{
    id: string;
    sender_type: string;
    body: string;
    attachment_name: string | null;
    created_at: string;
  }>;
}

export default function MerchantHelpPage() {
  const { org } = useDashboard();
  const [articles, setArticles] = useState<HelpArticle[]>([]);
  const [searchQ, setSearchQ] = useState('');
  const [tickets, setTickets] = useState<TicketRow[]>([]);
  const [selected, setSelected] = useState<TicketDetail | null>(null);
  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState('payment_failed');
  const [paymentRef, setPaymentRef] = useState('');
  const [description, setDescription] = useState('');
  const [replyText, setReplyText] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadAll(q = searchQ) {
    if (!org) return;
    const [aRes, tRes] = await Promise.all([
      bffFetch<HelpArticle[]>(
        `/api/proxy/organizations/${org.id}/help/articles${q ? `?q=${encodeURIComponent(q)}` : ''}`,
      ),
      bffFetch<TicketRow[]>(`/api/proxy/organizations/${org.id}/help/tickets`),
    ]);
    if (aRes.ok && Array.isArray(aRes.data)) setArticles(aRes.data);
    if (tRes.ok && Array.isArray(tRes.data)) setTickets(tRes.data);
  }

  useEffect(() => {
    void loadAll('');
  }, [org]);

  async function openTicket(ticketId: string) {
    if (!org) return;
    const res = await bffFetch<TicketDetail>(`/api/proxy/organizations/${org.id}/help/tickets/${ticketId}`);
    if (res.ok) setSelected(res.data);
  }

  async function createTicket(e: FormEvent) {
    e.preventDefault();
    if (!org) return;
    setError(null);
    setNotice(null);
    const res = await bffFetch<TicketRow>(`/api/proxy/organizations/${org.id}/help/tickets`, {
      method: 'POST',
      body: JSON.stringify({
        category,
        subject,
        description,
        paymentReference: paymentRef || undefined,
      }),
    });
    if (!res.ok) {
      setError((res.data as { message?: string })?.message ?? 'Could not create ticket');
      return;
    }
    setSubject('');
    setPaymentRef('');
    setDescription('');
    setNotice(`Ticket ${res.data.ticket_number} created.`);
    await loadAll();
  }

  async function sendReply(e: FormEvent) {
    e.preventDefault();
    if (!org || !selected) return;
    const res = await bffFetch(
      `/api/proxy/organizations/${org.id}/help/tickets/${selected.ticket.id}/reply`,
      {
        method: 'POST',
        body: JSON.stringify({ body: replyText }),
      },
    );
    if (res.ok) {
      setReplyText('');
      await openTicket(selected.ticket.id);
    }
  }

  async function rateTicket(rating: number) {
    if (!org || !selected) return;
    const res = await bffFetch(
      `/api/proxy/organizations/${org.id}/help/tickets/${selected.ticket.id}/rate`,
      {
        method: 'POST',
        body: JSON.stringify({ rating }),
      },
    );
    if (res.ok) {
      setNotice('Thank you for rating this support response.');
      await openTicket(selected.ticket.id);
      await loadAll();
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold">Help &amp; Self-Service Centre</h1>
        <p className="text-sm opacity-75 mt-1">
          Search guides, track support tickets &amp; SLAs, or raise an issue with Sika Support.
        </p>
      </div>

      {notice && <div className="p-3 rounded-xl text-sm bg-[#0F3D2E]/10 text-[#0F3D2E]">{notice}</div>}
      {error && <div role="alert" className="p-3 rounded-xl text-sm bg-[#B4442B]/10 text-[#B4442B]">{error}</div>}

      <SikaCard>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="text-lg font-bold">Help Articles</h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadAll(searchQ);
            }}
            className="flex gap-2"
          >
            <input
              type="search"
              placeholder="Search help articles…"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              className="min-h-[44px] px-3 rounded-xl border bg-white text-sm"
              style={{ borderColor: '#DDD2BE' }}
            />
            <SikaButton type="submit" variant="secondary">Search</SikaButton>
          </form>
        </div>
        <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-3">
          {articles.map((a) => (
            <div key={a.id} className="p-3 rounded-xl border bg-white/75" style={{ borderColor: '#E5DAC6' }}>
              <span className="text-xs font-mono uppercase opacity-65">{a.context_key}</span>
              <h3 className="font-bold text-sm mt-0.5">{a.title}</h3>
              <p className="text-xs opacity-75 mt-1">{a.summary}</p>
              <p className="text-xs mt-2">{a.body}</p>
            </div>
          ))}
        </div>
      </SikaCard>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <SikaCard>
          <h2 className="text-lg font-bold mb-3">Open a Support Ticket</h2>
          <form onSubmit={createTicket} className="space-y-3">
            <div>
              <label className="block text-xs font-semibold mb-1" htmlFor="tkt-cat">Category</label>
              <select
                id="tkt-cat"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl border bg-white text-sm"
                style={{ borderColor: '#DDD2BE' }}
              >
                <option value="payment_failed">Why did a payment fail?</option>
                <option value="refund">Refund help</option>
                <option value="dispute">Dispute / chargeback</option>
                <option value="payout_delay">Payout delay</option>
                <option value="complaint">Customer complaint</option>
                <option value="other">Other</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1" htmlFor="tkt-ref">Payment reference (optional)</label>
              <input
                id="tkt-ref"
                placeholder="SK-..."
                value={paymentRef}
                onChange={(e) => setPaymentRef(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl border bg-white text-sm"
                style={{ borderColor: '#DDD2BE' }}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1" htmlFor="tkt-sub">Subject</label>
              <input
                id="tkt-sub"
                required
                placeholder="Brief summary of the issue"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl border bg-white text-sm"
                style={{ borderColor: '#DDD2BE' }}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1" htmlFor="tkt-desc">Details</label>
              <textarea
                id="tkt-desc"
                required
                rows={3}
                placeholder="Describe what happened..."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full p-3 rounded-xl border bg-white text-sm"
                style={{ borderColor: '#DDD2BE' }}
              />
            </div>
            <SikaButton type="submit" className="w-full sm:w-auto">Submit Ticket</SikaButton>
          </form>
        </SikaCard>

        <SikaCard>
          <h2 className="text-lg font-bold mb-3">My Tickets ({tickets.length})</h2>
          {tickets.length === 0 ? (
            <p className="text-sm opacity-70">No tickets yet.</p>
          ) : (
            <div className="space-y-2">
              {tickets.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => openTicket(t.id)}
                  className="w-full text-left p-3 rounded-xl border bg-white/75 hover:bg-white cursor-pointer min-h-[44px]"
                  style={{ borderColor: '#E5DAC6' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold">{t.ticket_number}</span>
                    <span className="text-xs font-semibold uppercase">{t.status}</span>
                  </div>
                  <p className="text-sm font-semibold mt-0.5">{t.subject}</p>
                  <p className="text-xs opacity-70">
                    SLA due: {new Date(t.sla_due_at).toLocaleString()}
                  </p>
                </button>
              ))}
            </div>
          )}
        </SikaCard>
      </div>

      {selected && (
        <SikaCard>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold">
              {selected.ticket.ticket_number}: {selected.ticket.subject}
            </h2>
            <span className="text-xs font-semibold uppercase px-2 py-1 rounded bg-[#E9DFCD]">
              {selected.ticket.status}
            </span>
          </div>
          <div className="mt-3 space-y-2">
            {selected.messages.map((m) => (
              <div key={m.id} className="p-3 rounded-xl border bg-white/80 text-sm" style={{ borderColor: '#E5DAC6' }}>
                <p className="text-xs font-bold uppercase opacity-65">{m.sender_type}</p>
                <p className="mt-1">{m.body}</p>
              </div>
            ))}
          </div>
          <form onSubmit={sendReply} className="mt-3 flex flex-col sm:flex-row gap-2">
            <input
              required
              placeholder="Write a reply…"
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
              className="flex-1 min-h-[44px] px-3 rounded-xl border bg-white text-sm"
              style={{ borderColor: '#DDD2BE' }}
            />
            <SikaButton type="submit">Send Reply</SikaButton>
          </form>
          <div className="mt-4 pt-3 border-t flex flex-wrap items-center gap-2 text-xs" style={{ borderColor: '#E5DAC6' }}>
            <span className="font-semibold">Rate support:</span>
            {[1, 2, 3, 4, 5].map((star) => (
              <button
                key={star}
                type="button"
                onClick={() => rateTicket(star)}
                className="min-h-[44px] min-w-[44px] rounded-xl border font-bold cursor-pointer"
                style={{
                  borderColor: '#DDD2BE',
                  backgroundColor: selected.ticket.rating === star ? '#0F3D2E' : '#fff',
                  color: selected.ticket.rating === star ? '#F3EBDD' : '#14201B',
                }}
              >
                {star}★
              </button>
            ))}
          </div>
        </SikaCard>
      )}
    </div>
  );
}
