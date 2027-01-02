import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { PG_POOL } from '../database/database.module.js';

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

@Injectable()
export class ApiKeysService {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async createApiKey(
    orgId: string,
    userId: string,
    input: { name?: string; livemode: boolean; scopes?: string[] },
  ) {
    const orgRes = await this.pool.query(
      `SELECT status FROM sika.organizations WHERE id = $1`,
      [orgId],
    );
    if (orgRes.rowCount === 0) {
      throw new NotFoundException('Organization not found');
    }

    const orgStatus = orgRes.rows[0]!.status as string;
    if (input.livemode && orgStatus !== 'live') {
      throw new ForbiddenException('Live API keys can only be created for organizations with status "live"');
    }

    const prefix = input.livemode ? 'live' : 'test';
    const publicKey = `pk_${prefix}_${randomBytes(18).toString('base64url')}`;
    const secretKey = `sk_${prefix}_${randomBytes(24).toString('base64url')}`;
    const secretPrefix = secretKey.slice(0, 12);
    const secretHash = sha256Hex(secretKey);
    const scopes =
      input.scopes && input.scopes.length > 0
        ? input.scopes
        : ['payments:write', 'payments:read'];

    const res = await this.pool.query(
      `INSERT INTO sika.api_keys
         (organization_id, livemode, name, public_key, secret_prefix, secret_hash, scopes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, organization_id, livemode, name, public_key, secret_prefix, scopes, created_at`,
      [
        orgId,
        input.livemode,
        input.name?.trim() || 'Default',
        publicKey,
        secretPrefix,
        secretHash,
        scopes,
        userId,
      ],
    );

    const row = res.rows[0]!;
    return {
      id: row.id as string,
      organizationId: row.organization_id as string,
      livemode: row.livemode as boolean,
      name: row.name as string,
      publicKey: row.public_key as string,
      secretKey, // Shown ONCE
      secretPrefix: row.secret_prefix as string,
      scopes: row.scopes as string[],
      createdAt: row.created_at,
    };
  }

  async listApiKeys(orgId: string) {
    const res = await this.pool.query(
      `SELECT id, organization_id, livemode, name, public_key, secret_prefix, scopes,
              last_used_at, created_at, revoked_at
       FROM sika.api_keys
       WHERE organization_id = $1
       ORDER BY created_at DESC`,
      [orgId],
    );

    return res.rows.map((row) => ({
      id: row.id as string,
      organizationId: row.organization_id as string,
      livemode: row.livemode as boolean,
      name: row.name as string,
      publicKey: row.public_key as string,
      secretMasked: `${row.secret_prefix as string}...`,
      scopes: row.scopes as string[],
      lastUsedAt: row.last_used_at,
      createdAt: row.created_at,
      revokedAt: row.revoked_at,
    }));
  }

  async revokeApiKey(orgId: string, keyId: string) {
    const res = await this.pool.query(
      `UPDATE sika.api_keys
       SET revoked_at = COALESCE(revoked_at, now())
       WHERE id = $1 AND organization_id = $2
       RETURNING id, revoked_at`,
      [keyId, orgId],
    );
    if (res.rowCount === 0) {
      throw new NotFoundException('API key not found');
    }
    return { id: res.rows[0]!.id as string, revokedAt: res.rows[0]!.revoked_at };
  }
}
