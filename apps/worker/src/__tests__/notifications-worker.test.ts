import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import type { EmailProvider } from '@sika/notifications';
import { WorkerService } from '../worker.service.js';

describe('Worker notification outbox delivery', () => {
  let pool: pg.Pool;
  let worker: WorkerService;

  beforeAll(() => {
    const dbUrl =
      process.env.DATABASE_URL ??
      'postgresql://sika_app:sika_app_dev_password@localhost:5432/sika';
    pool = new pg.Pool({ connectionString: dbUrl });
    worker = new WorkerService(
      pool,
      null,
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    );
  });

  beforeEach(async () => {
    await pool.query(
      `UPDATE sika.notifications SET status = 'sent' WHERE status = 'queued'`,
    );
  });

  afterAll(async () => {
    await pool.end();
  });

  it('delivers queued email once and never double-sends on subsequent runs', async () => {
    const dest = `worker-once-${Date.now()}@sika.gh`;
    const ins = await pool.query<{ id: string }>(
      `INSERT INTO sika.notifications (channel, destination, template, subject, html_body, text_body, status, next_attempt_at)
       VALUES ('email', $1, 'merchant_welcome', 'Welcome', '<p>Hi</p>', 'Hi', 'queued', now())
       RETURNING id`,
      [dest],
    );
    const id = ins.rows[0]!.id;

    const sendSpy = vi.fn(async () => ({
      provider: 'smtp' as const,
      messageId: 'msg-1',
      mailboxOnly: false,
    }));
    const mockProvider: EmailProvider = { name: 'smtp', send: sendSpy };

    await worker.deliverQueuedNotifications(mockProvider);
    await worker.deliverQueuedNotifications(mockProvider);

    expect(sendSpy).toHaveBeenCalledTimes(1);
    const row = await pool.query(
      `SELECT status::text AS status, provider_message_id FROM sika.notifications WHERE id = $1`,
      [id],
    );
    expect(row.rows[0]?.status).toBe('sent');
    expect(row.rows[0]?.provider_message_id).toBe('msg-1');
  });

  it('marks email as failed after 5 failed delivery attempts', async () => {
    const dest = `worker-fail-${Date.now()}@sika.gh`;
    const ins = await pool.query<{ id: string }>(
      `INSERT INTO sika.notifications (channel, destination, template, subject, html_body, text_body, status, attempts, max_attempts, next_attempt_at)
       VALUES ('email', $1, 'merchant_welcome', 'Welcome', '<p>Hi</p>', 'Hi', 'queued', 0, 5, now())
       RETURNING id`,
      [dest],
    );
    const id = ins.rows[0]!.id;

    const failingProvider: EmailProvider = {
      name: 'smtp',
      send: async () => {
        throw new Error('SMTP connection refused');
      },
    };

    for (let i = 0; i < 5; i += 1) {
      await pool.query(`UPDATE sika.notifications SET next_attempt_at = now() WHERE id = $1`, [id]);
      await worker.deliverQueuedNotifications(failingProvider);
    }

    const row = await pool.query(
      `SELECT status::text AS status, attempts, error FROM sika.notifications WHERE id = $1`,
      [id],
    );
    expect(row.rows[0]?.status).toBe('failed');
    expect(row.rows[0]?.attempts).toBe(5);
    expect(row.rows[0]?.error).toContain('SMTP connection refused');
  });

  it('routes non-allowlisted recipients to Test mailbox when EMAIL_ALLOWLIST is set', async () => {
    const prevAllowlist = process.env.EMAIL_ALLOWLIST;
    process.env.EMAIL_ALLOWLIST = '@munpesa.com';

    try {
      const blockedDest = `stranger-${Date.now()}@gmail.com`;
      const allowedDest = `allowed-${Date.now()}@munpesa.com`;

      const ins1 = await pool.query<{ id: string }>(
        `INSERT INTO sika.notifications (channel, destination, template, subject, html_body, text_body, status, next_attempt_at)
         VALUES ('email', $1, 'merchant_welcome', 'Welcome', '<p>Hi</p>', 'Hi', 'queued', now())
         RETURNING id`,
        [blockedDest],
      );
      const ins2 = await pool.query<{ id: string }>(
        `INSERT INTO sika.notifications (channel, destination, template, subject, html_body, text_body, status, next_attempt_at)
         VALUES ('email', $1, 'merchant_welcome', 'Welcome', '<p>Hi</p>', 'Hi', 'queued', now())
         RETURNING id`,
        [allowedDest],
      );

      const sendSpy = vi.fn(async () => ({
        provider: 'resend' as const,
        messageId: 'resend-1',
        mailboxOnly: false,
      }));
      const mockProvider: EmailProvider = { name: 'resend', send: sendSpy };

      await worker.deliverQueuedNotifications(mockProvider);

      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect(sendSpy.mock.calls[0]?.[0]?.to).toBe(allowedDest);

      const r1 = await pool.query(
        `SELECT status::text AS status, mailbox_only FROM sika.notifications WHERE id = $1`,
        [ins1.rows[0]!.id],
      );
      expect(r1.rows[0]?.status).toBe('sent');
      expect(r1.rows[0]?.mailbox_only).toBe(true);
    } finally {
      if (prevAllowlist === undefined) delete process.env.EMAIL_ALLOWLIST;
      else process.env.EMAIL_ALLOWLIST = prevAllowlist;
    }
  });
});
