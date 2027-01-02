import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import * as argon2 from 'argon2';
import type pg from 'pg';
import type { Redis } from 'ioredis';
import { withTransaction } from '@sika/ledger';
import {
  assertSafeEmailAddress,
  renderEmailTemplate,
  SECURITY_EMAIL_TEMPLATES,
  type EmailTemplateKey,
} from '@sika/notifications';
import { loadConfig } from '../config.js';
import { PG_POOL } from '../database/database.module.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

export type Queryable = pg.Pool | pg.PoolClient;

export interface EnqueueEmailInput {
  to: string;
  template: EmailTemplateKey;
  data: Record<string, unknown>;
  eventId?: string;
  idempotencyKey?: string;
  userId?: string | null;
  organizationId?: string | null;
  tags?: string[];
  skipRateLimit?: boolean;
}

const SECURITY_EMAIL_HOURLY_LIMIT = 5;

@Injectable()
export class NotificationsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  getAppBaseUrl(): string {
    return loadConfig().appBaseUrl;
  }

  private sha256(raw: string): string {
    return createHash('sha256').update(raw).digest('hex');
  }

  async enqueueEmail(
    db: Queryable,
    input: EnqueueEmailInput,
  ): Promise<{ id: string | null; skipped: boolean; reason?: string }> {
    const to = assertSafeEmailAddress(input.to);
    const isSecurity = SECURITY_EMAIL_TEMPLATES.has(input.template);

    // Optional email preference check (security emails can never be turned off)
    if (!isSecurity) {
      if (input.template === 'weekly_summary' && input.userId) {
        const pref = await db.query<{ enabled: boolean }>(
          `SELECT enabled FROM sika.notification_preferences
           WHERE user_id = $1 AND template = 'weekly_summary'`,
          [input.userId],
        );
        if (!pref.rows[0]?.enabled) {
          return { id: null, skipped: true, reason: 'weekly_summary_opt_out' };
        }
      }
      if (input.template === 'customer_payment_receipt' && input.organizationId) {
        const orgRes = await db.query<{ send_customer_receipts: boolean }>(
          `SELECT send_customer_receipts FROM sika.organizations WHERE id = $1`,
          [input.organizationId],
        );
        if (!orgRes.rows[0]?.send_customer_receipts) {
          return { id: null, skipped: true, reason: 'receipts_disabled' };
        }
      }
      if (input.userId) {
        const pref = await db.query<{ enabled: boolean }>(
          `SELECT enabled FROM sika.notification_preferences
           WHERE user_id = $1 AND template = $2`,
          [input.userId, input.template],
        );
        if (pref.rows[0] && pref.rows[0].enabled === false) {
          return { id: null, skipped: true, reason: 'unsubscribed' };
        }
      }
    }

    // Rate limit per recipient on security emails (max 5/hour)
    if (isSecurity && !input.skipRateLimit) {
      const rlKey = `sika:sec_email_rl:${to}`;
      const count = await this.redis.incr(rlKey);
      if (count === 1) {
        await this.redis.expire(rlKey, 3600);
      }
      if (count > SECURITY_EMAIL_HOURLY_LIMIT) {
        throw new HttpException(
          'Too many security emails sent to this address. Please try again later.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    const rendered = renderEmailTemplate(input.template, input.data);
    const idempotencyKey =
      input.idempotencyKey ??
      (input.eventId ? `${input.eventId}:${input.template}:${to}` : null);

    const ins = await db.query<{ id: string }>(
      `INSERT INTO sika.notifications (
         user_id, organization_id, channel, destination, template, variables,
         status, event_id, idempotency_key, subject, html_body, text_body, tags, next_attempt_at
       )
       VALUES ($1, $2, 'email', $3, $4, $5::jsonb, 'queued', $6, $7, $8, $9, $10, $11::text[], now())
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        input.userId ?? null,
        input.organizationId ?? null,
        to,
        input.template,
        JSON.stringify(input.data),
        input.eventId ?? null,
        idempotencyKey,
        rendered.subject,
        rendered.html,
        rendered.text,
        input.tags ?? [input.template],
      ],
    );

    if ((ins.rowCount ?? 0) === 0) {
      return { id: null, skipped: true, reason: 'duplicate_idempotency' };
    }

    return { id: ins.rows[0]!.id, skipped: false };
  }

  async enqueueStaffAlertByRoles(
    db: Queryable,
    roles: string[],
    template: 'staff_approval_waiting' | 'staff_reconciliation_mismatch' | 'staff_provider_down',
    eventId: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    const staffRes = await db.query<{ id: string; email: string }>(
      `SELECT DISTINCT u.id, u.email
       FROM sika.users u
       LEFT JOIN sika.staff_roles sr ON sr.user_id = u.id
       WHERE u.status = 'active'
         AND u.email IS NOT NULL
         AND (
           u.platform_role::text = ANY($1::text[])
           OR sr.role::text = ANY($1::text[])
         )`,
      [roles],
    );

    for (const staff of staffRes.rows) {
      await this.enqueueEmail(db, {
        to: staff.email,
        template,
        data,
        eventId,
        userId: staff.id,
        skipRateLimit: true,
      });
    }
  }

  async createActionToken(
    db: Queryable,
    opts: {
      userId?: string | null;
      organizationId?: string | null;
      purpose: 'verify_email' | 'password_reset' | 'unsubscribe' | 'security_review';
      ttlSeconds: number;
      payload?: Record<string, unknown>;
    },
  ): Promise<string> {
    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = this.sha256(rawToken);
    const expiresAt = new Date(Date.now() + opts.ttlSeconds * 1000);

    await db.query(
      `INSERT INTO sika.email_action_tokens
         (user_id, organization_id, purpose, token_hash, payload, expires_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
      [
        opts.userId ?? null,
        opts.organizationId ?? null,
        opts.purpose,
        tokenHash,
        JSON.stringify(opts.payload ?? {}),
        expiresAt.toISOString(),
      ],
    );
    return rawToken;
  }

  async consumeActionToken(
    rawToken: string,
    expectedPurpose: 'verify_email' | 'password_reset' | 'unsubscribe' | 'security_review',
  ) {
    if (!rawToken?.trim()) {
      throw new BadRequestException('token is required');
    }
    const tokenHash = this.sha256(rawToken.trim());

    return withTransaction(this.pool, async (client) => {
      const res = await client.query<{
        id: string;
        user_id: string | null;
        organization_id: string | null;
        purpose: string;
        payload: Record<string, unknown>;
        expires_at: string;
        used_at: string | null;
      }>(
        `SELECT id, user_id, organization_id, purpose, payload, expires_at, used_at
         FROM sika.email_action_tokens
         WHERE token_hash = $1
         FOR UPDATE`,
        [tokenHash],
      );

      const row = res.rows[0];
      if (!row || row.purpose !== expectedPurpose) {
        throw new BadRequestException('Invalid verification link');
      }
      if (row.used_at) {
        throw new BadRequestException('This link has already been used');
      }
      if (new Date(row.expires_at).getTime() <= Date.now()) {
        throw new BadRequestException('This link has expired');
      }

      await client.query(
        `UPDATE sika.email_action_tokens SET used_at = now() WHERE id = $1`,
        [row.id],
      );

      return row;
    });
  }

  async verifyEmail(rawToken: string): Promise<{ verified: true; userId: string }> {
    const token = await this.consumeActionToken(rawToken, 'verify_email');
    if (!token.user_id) {
      throw new BadRequestException('Token is not linked to a user');
    }

    await withTransaction(this.pool, async (client) => {
      await client.query(
        `UPDATE sika.users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1`,
        [token.user_id],
      );
      await client.query(
        `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
         VALUES ('user', $1, 'user.email_verified', 'user', $1, '{}'::jsonb)`,
        [token.user_id],
      );
    });

    return { verified: true, userId: token.user_id };
  }

  async requestPasswordReset(emailRaw: string): Promise<{ ok: true }> {
    const email = assertSafeEmailAddress(emailRaw);
    const userRes = await this.pool.query<{ id: string; full_name: string; email: string }>(
      `SELECT id, full_name, email FROM sika.users WHERE LOWER(email) = LOWER($1) AND status = 'active' LIMIT 1`,
      [email],
    );
    const user = userRes.rows[0];
    if (!user) {
      return { ok: true };
    }

    await withTransaction(this.pool, async (client) => {
      const token = await this.createActionToken(client, {
        userId: user.id,
        purpose: 'password_reset',
        ttlSeconds: 30 * 60, // 30 minutes
      });
      await this.enqueueEmail(client, {
        to: user.email,
        template: 'password_reset',
        data: {
          fullName: user.full_name,
          resetUrl: `${this.getAppBaseUrl()}/reset-password?token=${token}`,
        },
        userId: user.id,
      });
    });

    return { ok: true };
  }

  async confirmPasswordReset(rawToken: string, newPassword: string): Promise<{ reset: true }> {
    if (!newPassword || newPassword.length < 8) {
      throw new BadRequestException('newPassword must be at least 8 characters');
    }
    const token = await this.consumeActionToken(rawToken, 'password_reset');
    if (!token.user_id) {
      throw new BadRequestException('Token is not linked to a user');
    }

    const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });
    await withTransaction(this.pool, async (client) => {
      const uRes = await client.query<{ email: string | null; full_name: string }>(
        `UPDATE sika.users
         SET password_hash = $2, failed_login_count = 0, locked_until = NULL
         WHERE id = $1
         RETURNING email, full_name`,
        [token.user_id, passwordHash],
      );
      await client.query(
        `UPDATE sika.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
        [token.user_id],
      );
      await client.query(
        `UPDATE sika.refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
        [token.user_id],
      );

      const user = uRes.rows[0];
      if (user?.email) {
        await this.enqueueEmail(client, {
          to: user.email,
          template: 'password_changed',
          data: {
            fullName: user.full_name,
            changedAt: new Date().toUTCString(),
            securityUrl: `${this.getAppBaseUrl()}/dashboard/settings/security`,
          },
          userId: token.user_id,
        });
      }
    });

    return { reset: true };
  }

  async unsubscribe(rawToken: string): Promise<{ unsubscribed: true; template: string }> {
    const token = await this.consumeActionToken(rawToken, 'unsubscribe');
    const template = String(token.payload?.template ?? '');
    if (!template || SECURITY_EMAIL_TEMPLATES.has(template as EmailTemplateKey)) {
      throw new BadRequestException('Security emails cannot be unsubscribed');
    }
    if (!token.user_id) {
      throw new BadRequestException('Invalid unsubscribe token');
    }

    await this.pool.query(
      `INSERT INTO sika.notification_preferences (user_id, template, enabled, updated_at)
       VALUES ($1, $2, false, now())
       ON CONFLICT (user_id, template) WHERE user_id IS NOT NULL
       DO UPDATE SET enabled = false, updated_at = now()`,
      [token.user_id, template],
    );

    return { unsubscribed: true, template };
  }

  async updatePreferences(
    userId: string,
    body: { template: string; enabled: boolean },
  ): Promise<{ template: string; enabled: boolean }> {
    if (!body.template || SECURITY_EMAIL_TEMPLATES.has(body.template as EmailTemplateKey)) {
      throw new BadRequestException('Security emails cannot be turned off');
    }

    await this.pool.query(
      `INSERT INTO sika.notification_preferences (user_id, template, enabled, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (user_id, template) WHERE user_id IS NOT NULL
       DO UPDATE SET enabled = $3, updated_at = now()`,
      [userId, body.template, Boolean(body.enabled)],
    );

    return { template: body.template, enabled: Boolean(body.enabled) };
  }

  async handleBounceWebhook(
    rawBody: Buffer,
    signatureHeader: string | undefined,
    payload: { email?: string; reason?: string; provider?: string; eventId?: string },
  ): Promise<{ recorded: true; email: string }> {
    const secret = process.env.EMAIL_WEBHOOK_SECRET ?? 'sika-dev-email-webhook-secret';
    if (!signatureHeader) {
      throw new UnauthorizedException('Missing webhook signature');
    }
    const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
    const actual = signatureHeader.replace(/^v1=/, '').trim();
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(actual, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    if (!payload.email) {
      throw new BadRequestException('email is required');
    }
    const email = assertSafeEmailAddress(payload.email);

    await withTransaction(this.pool, async (client) => {
      await client.query(
        `INSERT INTO sika.email_bounces (email, reason, provider, provider_event_id, bounced_at)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (email) DO UPDATE
           SET reason = EXCLUDED.reason,
               provider = EXCLUDED.provider,
               provider_event_id = EXCLUDED.provider_event_id,
               bounced_at = now()`,
        [email, payload.reason ?? 'hard_bounce', payload.provider ?? 'resend', payload.eventId ?? null],
      );
      await client.query(
        `UPDATE sika.notifications
         SET status = 'bounced'::sika.notify_status,
             bounced_at = now(),
             error = $2
         WHERE channel = 'email'
           AND LOWER(destination) = LOWER($1)
           AND status IN ('queued', 'sent')`,
        [email, payload.reason ?? 'hard_bounce'],
      );
    });

    return { recorded: true, email };
  }
}
