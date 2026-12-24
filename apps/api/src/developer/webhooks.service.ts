import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { encryptField, SsrfBlockedError, validateWebhookUrl } from '@sika/shared';
import { loadConfig } from '../config.js';
import { PG_POOL } from '../database/database.module.js';

@Injectable()
export class WebhooksService {
  private readonly config = loadConfig();

  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async createEndpoint(
    orgId: string,
    input: { url: string; livemode: boolean; eventTypes?: string[] },
  ) {
    if (!input.url || !input.url.startsWith('https://')) {
      throw new BadRequestException('Webhook URL must start with https://');
    }
    try {
      await validateWebhookUrl(input.url);
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        throw new BadRequestException(err.message);
      }
      throw err;
    }

    const signingSecret = `whsec_${randomBytes(24).toString('base64url')}`;
    const ciphertext = encryptField(signingSecret, this.config.encryptionKeyHex);
    const eventTypes =
      input.eventTypes && input.eventTypes.length > 0 ? input.eventTypes : ['*'];

    const res = await this.pool.query(
      `INSERT INTO sika.webhook_endpoints
         (organization_id, livemode, url, signing_secret_ciphertext, event_types)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, organization_id, livemode, url, event_types, enabled, created_at`,
      [orgId, input.livemode, input.url.trim(), ciphertext, eventTypes],
    );

    const row = res.rows[0]!;
    return {
      id: row.id as string,
      organizationId: row.organization_id as string,
      livemode: row.livemode as boolean,
      url: row.url as string,
      eventTypes: row.event_types as string[],
      enabled: row.enabled as boolean,
      signingSecret, // Shown once
      createdAt: row.created_at,
    };
  }

  async listEndpoints(orgId: string) {
    const res = await this.pool.query(
      `SELECT id, organization_id, livemode, url, event_types, enabled, created_at
       FROM sika.webhook_endpoints
       WHERE organization_id = $1
       ORDER BY created_at DESC`,
      [orgId],
    );
    return res.rows;
  }

  async resendEvent(orgId: string, eventId: string) {
    const evRes = await this.pool.query(
      `SELECT id, livemode, type FROM sika.events WHERE id = $1 AND organization_id = $2`,
      [eventId, orgId],
    );
    if (evRes.rowCount === 0) {
      throw new NotFoundException('Event not found');
    }
    const ev = evRes.rows[0]!;

    const updated = await this.pool.query(
      `UPDATE sika.webhook_deliveries
       SET status = 'pending', next_attempt_at = now()
       WHERE event_id = $1
       RETURNING id`,
      [eventId],
    );

    if (updated.rowCount === 0) {
      await this.pool.query(
        `INSERT INTO sika.webhook_deliveries (event_id, endpoint_id, status, next_attempt_at)
         SELECT $1, we.id, 'pending', now()
         FROM sika.webhook_endpoints we
         WHERE we.organization_id = $2 AND we.livemode = $3 AND we.enabled = true
           AND ('*' = ANY(we.event_types) OR $4 = ANY(we.event_types))
         ON CONFLICT (event_id, endpoint_id) DO NOTHING`,
        [eventId, orgId, ev.livemode, ev.type],
      );
    }

    return { queued: true, eventId };
  }

  async sendTestWebhook(orgId: string, endpointId: string) {
    const epRes = await this.pool.query(
      `SELECT id, livemode, enabled
       FROM sika.webhook_endpoints
       WHERE id = $1 AND organization_id = $2`,
      [endpointId, orgId],
    );
    if (epRes.rowCount === 0) {
      throw new NotFoundException('Webhook endpoint not found');
    }
    const ep = epRes.rows[0]!;
    const evRes = await this.pool.query(
      `INSERT INTO sika.events (organization_id, livemode, type, entity_type, entity_id, payload)
       VALUES ($1, $2, 'webhook.test', 'webhook_endpoint', $3, $4::jsonb)
       RETURNING id`,
      [
        orgId,
        ep.livemode,
        endpointId,
        JSON.stringify({ test: true, endpointId, sentAt: new Date().toISOString() }),
      ],
    );
    const eventId = evRes.rows[0]!.id as string;

    await this.pool.query(
      `INSERT INTO sika.webhook_deliveries (event_id, endpoint_id, status, next_attempt_at)
       VALUES ($1, $2, 'pending', now())
       ON CONFLICT (event_id, endpoint_id) DO NOTHING`,
      [eventId, endpointId],
    );

    return { queued: true, eventId, endpointId, type: 'webhook.test' };
  }
}
