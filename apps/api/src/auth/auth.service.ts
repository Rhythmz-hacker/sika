import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  type OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import type pg from 'pg';
import { Redis } from 'ioredis';
import { withTransaction } from '@sika/ledger';
import { hashForLookup, normalizeGhanaPhone } from '@sika/shared';
import { loadConfig } from '../config.js';
import { PG_POOL } from '../database/database.module.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import { OtpDispatcher } from './otp.dispatcher.js';
import type { AuthenticatedUser, OtpChannel, OtpPurpose, TokenPair } from './auth.types.js';

const ACCESS_TTL_SECONDS = 15 * 60; // 15 minutes
const REFRESH_TTL_DAYS = 30;
const OTP_TTL_SECONDS = 5 * 60; // 5 minutes
const OTP_MAX_ATTEMPTS = 5;
const OTP_RATE_LIMIT_MAX = 3;
const OTP_RATE_LIMIT_WINDOW_SECONDS = 15 * 60; // 15 minutes
const LOGIN_MAX_FAILED_ATTEMPTS = 5;
const LOGIN_LOCKOUT_MINUTES = 15;
const PIN_MAX_FAILED_ATTEMPTS = 3;
const PIN_LOCKOUT_MINUTES = 30;

function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function normalizeDestination(raw: string): { kind: 'phone' | 'email'; value: string } {
  const trimmed = raw.trim();
  if (trimmed.includes('@')) {
    return { kind: 'email', value: trimmed.toLowerCase() };
  }
  return { kind: 'phone', value: normalizeGhanaPhone(trimmed) };
}

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly config = loadConfig();
  private dummyPasswordHash = '';

  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(OtpDispatcher) private readonly otpDispatcher: OtpDispatcher,
  ) {}

  async onModuleInit(): Promise<void> {
    this.dummyPasswordHash = await argon2.hash('sika-dummy-constant-time-password', {
      type: argon2.argon2id,
    });
  }

  async register(input: {
    fullName: string;
    phone?: string;
    email?: string;
    password?: string;
    deviceFingerprint?: string;
    ip?: string;
    userAgent?: string;
  }): Promise<{
    user: { id: string; fullName: string; phoneE164: string | null; email: string | null };
    tokens: TokenPair;
  }> {
    if (!input.fullName?.trim()) {
      throw new BadRequestException('fullName is required');
    }
    if (!input.phone && !input.email) {
      throw new BadRequestException('Either phone or email is required');
    }

    const phoneE164 = input.phone ? normalizeGhanaPhone(input.phone) : null;
    const email = input.email ? input.email.trim().toLowerCase() : null;
    const passwordHash = input.password
      ? await argon2.hash(input.password, { type: argon2.argon2id })
      : null;

    try {
      const created = await withTransaction(this.pool, async (client) => {
        const res = await client.query(
          `INSERT INTO users (full_name, email, phone_e164, password_hash)
           VALUES ($1, $2, $3, $4)
           RETURNING id, full_name, email, phone_e164, platform_role`,
          [input.fullName.trim(), email, phoneE164, passwordHash],
        );
        const user = res.rows[0]!;
        const tokens = await this.issueSessionTokens(client, {
          userId: user.id as string,
          platformRole: user.platform_role as string,
          deviceFingerprint: input.deviceFingerprint,
          trustDevice: true,
          ip: input.ip,
          userAgent: input.userAgent,
        });
        return { user, tokens };
      });

      return {
        user: {
          id: created.user.id as string,
          fullName: created.user.full_name as string,
          phoneE164: (created.user.phone_e164 as string | null) ?? null,
          email: (created.user.email as string | null) ?? null,
        },
        tokens: created.tokens,
      };
    } catch (err: unknown) {
      const pgErr = err as { code?: string };
      if (pgErr?.code === '23505') {
        throw new ConflictException('An account with this phone or email already exists');
      }
      throw err;
    }
  }

  async requestOtp(input: {
    destination: string;
    purpose: OtpPurpose;
    channel?: OtpChannel;
  }): Promise<{ sent: true; expiresInSeconds: number }> {
    let normalized: { kind: 'phone' | 'email'; value: string };
    try {
      normalized = normalizeDestination(input.destination);
    } catch {
      throw new BadRequestException('Invalid phone number or email');
    }

    const rateKey = `otp:rate:${input.purpose}:${normalized.value}`;
    const count = await this.redis.incr(rateKey);
    if (count === 1) {
      await this.redis.expire(rateKey, OTP_RATE_LIMIT_WINDOW_SECONDS);
    }
    if (count > OTP_RATE_LIMIT_MAX) {
      throw new HttpException(
        'Too many OTP requests. Please wait 15 minutes.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const codeHash = hashForLookup(code, this.config.hashPepper);
    const channel: OtpChannel =
      input.channel ?? (normalized.kind === 'email' ? 'email' : 'sms');

    await withTransaction(this.pool, async (client) => {
      const userRes =
        normalized.kind === 'phone'
          ? await client.query('SELECT id FROM users WHERE phone_e164 = $1', [normalized.value])
          : await client.query('SELECT id FROM users WHERE email = $1', [normalized.value]);

      const userId = userRes.rowCount && userRes.rowCount > 0 ? (userRes.rows[0]!.id as string) : null;

      await client.query(
        `INSERT INTO otp_challenges (user_id, destination, purpose, channel, code_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))`,
        [userId, normalized.value, input.purpose, channel, codeHash, OTP_TTL_SECONDS],
      );

      if (userId !== null || input.purpose === 'signup') {
        await this.otpDispatcher.send({
          destination: normalized.value,
          channel,
          purpose: input.purpose,
          code,
        });
      }
    });

    return { sent: true, expiresInSeconds: OTP_TTL_SECONDS };
  }

  async verifyOtp(input: {
    destination: string;
    purpose: OtpPurpose;
    code: string;
    deviceFingerprint?: string;
    loginChallenge?: string;
    ip?: string;
    userAgent?: string;
  }): Promise<{ verified: true; tokens?: TokenPair }> {
    let challengePayload: { sub: string; fpHash: string; purpose: string; type: string } | null =
      null;
    if (input.loginChallenge) {
      try {
        challengePayload = jwt.verify(input.loginChallenge, this.config.jwtAccessSecret) as {
          sub: string;
          fpHash: string;
          purpose: string;
          type: string;
        };
      } catch {
        throw new UnauthorizedException('Invalid or expired login challenge');
      }
      if (
        challengePayload.type !== 'login_challenge' ||
        challengePayload.purpose !== 'login' ||
        input.purpose !== 'login'
      ) {
        throw new UnauthorizedException('Login challenge purpose mismatch');
      }
      const expectedFp = input.deviceFingerprint
        ? hashForLookup(input.deviceFingerprint, this.config.hashPepper)
        : 'none';
      if (challengePayload.fpHash !== expectedFp) {
        throw new UnauthorizedException('Login challenge device mismatch');
      }
    }
    let normalized: { kind: 'phone' | 'email'; value: string };
    try {
      normalized = normalizeDestination(input.destination);
    } catch {
      throw new BadRequestException('Invalid phone number or email');
    }

    if (!/^\d{6}$/.test(input.code)) {
      throw new UnauthorizedException('Invalid or expired OTP');
    }

    const codeHash = hashForLookup(input.code, this.config.hashPepper);

    return withTransaction(this.pool, async (client) => {
      const res = challengePayload
        ? await client.query(
            `SELECT * FROM otp_challenges
             WHERE user_id = $1 AND purpose = 'login' AND consumed_at IS NULL
             ORDER BY created_at DESC
             LIMIT 1`,
            [challengePayload.sub],
          )
        : await client.query(
            `SELECT * FROM otp_challenges
             WHERE destination = $1 AND purpose = $2 AND consumed_at IS NULL
             ORDER BY created_at DESC
             LIMIT 1`,
            [normalized.value, input.purpose],
          );

      if (res.rowCount === 0) {
        throw new UnauthorizedException('Invalid or expired OTP');
      }

      const challenge = res.rows[0]!;
      const expiresAt = new Date(challenge.expires_at as string);
      const attempts = Number(challenge.attempts);

      if (expiresAt.getTime() <= Date.now() || attempts >= OTP_MAX_ATTEMPTS) {
        throw new UnauthorizedException('Invalid or expired OTP');
      }

      if (challenge.code_hash !== codeHash) {
        await this.pool.query(
          `UPDATE sika.otp_challenges SET attempts = attempts + 1 WHERE id = $1 AND attempts < $2`,
          [challenge.id, OTP_MAX_ATTEMPTS],
        );
        throw new UnauthorizedException('Invalid or expired OTP');
      }

      const userId = challenge.user_id as string | null;
      if (challengePayload && userId !== challengePayload.sub) {
        throw new UnauthorizedException('Login challenge user mismatch');
      }

      const consumed = await client.query(
        `UPDATE otp_challenges SET consumed_at = now()
         WHERE id = $1 AND consumed_at IS NULL AND attempts < $2
         RETURNING id`,
        [challenge.id, OTP_MAX_ATTEMPTS],
      );
      if (consumed.rowCount === 0) {
        throw new UnauthorizedException('Invalid or expired OTP');
      }

      if (!userId) {
        return { verified: true };
      }

      if (normalized.kind === 'phone') {
        await client.query(
          `UPDATE users SET phone_verified_at = COALESCE(phone_verified_at, now()) WHERE id = $1`,
          [userId],
        );
      } else {
        await client.query(
          `UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1`,
          [userId],
        );
      }

      if (input.purpose === 'login' || input.purpose === 'signup') {
        const userRes = await client.query(
          `SELECT id, platform_role, status FROM users WHERE id = $1`,
          [userId],
        );
        const user = userRes.rows[0]!;
        if (user.status !== 'active') {
          throw new UnauthorizedException('Account is not active');
        }
        const tokens = await this.issueSessionTokens(client, {
          userId: user.id as string,
          platformRole: user.platform_role as string,
          deviceFingerprint: input.deviceFingerprint,
          trustDevice: Boolean(input.deviceFingerprint),
          ip: input.ip,
          userAgent: input.userAgent,
        });
        return { verified: true, tokens };
      }

      return { verified: true };
    });
  }

  async login(input: {
    identifier: string;
    password: string;
    deviceFingerprint?: string;
    ip?: string;
    userAgent?: string;
  }): Promise<
    | {
        requiresOtp: true;
        channel: OtpChannel;
        expiresInSeconds: number;
        loginChallenge: string;
      }
    | {
        requiresOtp: false;
        user: { id: string; fullName: string; phoneE164: string | null; email: string | null };
        tokens: TokenPair;
      }
  > {
    let normalized: { kind: 'phone' | 'email'; value: string };
    try {
      normalized = normalizeDestination(input.identifier);
    } catch {
      await argon2.verify(this.dummyPasswordHash, input.password ?? '');
      throw new UnauthorizedException('Invalid credentials');
    }

    const userLookup = await this.pool.query(
      normalized.kind === 'phone'
        ? `SELECT * FROM sika.users WHERE phone_e164 = $1`
        : `SELECT * FROM sika.users WHERE email = $1`,
      [normalized.value],
    );

    if (userLookup.rowCount === 0) {
      await argon2.verify(this.dummyPasswordHash, input.password ?? '');
      throw new UnauthorizedException('Invalid credentials');
    }

    const user = userLookup.rows[0]!;
    const userId = user.id as string;

    if (user.status !== 'active') {
      throw new UnauthorizedException('Account is not active');
    }

    if (user.locked_until && new Date(user.locked_until as string).getTime() > Date.now()) {
      throw new HttpException(
        'Account temporarily locked due to too many failed login attempts. Try again in 15 minutes.',
        423,
      );
    }

    const passwordHash = user.password_hash as string | null;
    const passwordValid = passwordHash
      ? await argon2.verify(passwordHash, input.password ?? '')
      : await argon2.verify(this.dummyPasswordHash, input.password ?? '').then(() => false);

    if (!passwordValid) {
      const updated = await this.pool.query(
        `UPDATE sika.users
         SET failed_login_count = CASE
               WHEN locked_until IS NOT NULL AND locked_until <= now() THEN 1
               ELSE failed_login_count + 1
             END,
             locked_until = CASE
               WHEN (CASE WHEN locked_until IS NOT NULL AND locked_until <= now() THEN 1 ELSE failed_login_count + 1 END) >= $2
               THEN now() + make_interval(mins => $3)
               ELSE NULL
             END
         WHERE id = $1
         RETURNING failed_login_count, locked_until`,
        [userId, LOGIN_MAX_FAILED_ATTEMPTS, LOGIN_LOCKOUT_MINUTES],
      );
      if (updated.rows[0]!.locked_until !== null) {
        throw new HttpException(
          'Account temporarily locked due to too many failed login attempts. Try again in 15 minutes.',
          423,
        );
      }
      throw new UnauthorizedException('Invalid credentials');
    }

    await this.pool.query(
      `UPDATE sika.users SET failed_login_count = 0, locked_until = NULL, last_login_at = now() WHERE id = $1`,
      [userId],
    );

    let deviceTrusted = false;
    if (input.deviceFingerprint) {
      const fpHash = hashForLookup(input.deviceFingerprint, this.config.hashPepper);
      const devRes = await this.pool.query(
        `SELECT id, trusted FROM sika.devices WHERE user_id = $1 AND fingerprint_hash = $2`,
        [userId, fpHash],
      );
      if (devRes.rowCount && devRes.rowCount > 0 && devRes.rows[0]!.trusted === true) {
        deviceTrusted = true;
      } else {
        await this.pool.query(
          `INSERT INTO sika.devices (user_id, fingerprint_hash, trusted, last_ip)
           VALUES ($1, $2, false, $3::inet)
           ON CONFLICT (user_id, fingerprint_hash)
           DO UPDATE SET last_seen_at = now(), last_ip = COALESCE(EXCLUDED.last_ip, devices.last_ip)`,
          [userId, fpHash, input.ip ?? null],
        );
      }
    }

    const isOpsUser = (user.platform_role as string) !== 'none';
    if (isOpsUser || !deviceTrusted) {
      const destination = (user.phone_e164 as string | null) ?? (user.email as string);
      const channel: OtpChannel = user.phone_e164 ? 'sms' : 'email';
      await this.requestOtp({ destination, purpose: 'login', channel });
      const fpHash = input.deviceFingerprint
        ? hashForLookup(input.deviceFingerprint, this.config.hashPepper)
        : 'none';
      const loginChallenge = jwt.sign(
        { type: 'login_challenge', sub: userId, fpHash, purpose: 'login' },
        this.config.jwtAccessSecret,
        { expiresIn: OTP_TTL_SECONDS },
      );
      return {
        requiresOtp: true,
        channel,
        expiresInSeconds: OTP_TTL_SECONDS,
        loginChallenge,
      };
    }

    const tokens = await withTransaction(this.pool, async (client) =>
      this.issueSessionTokens(client, {
        userId,
        platformRole: user.platform_role as string,
        deviceFingerprint: input.deviceFingerprint,
        trustDevice: true,
        ip: input.ip,
        userAgent: input.userAgent,
      }),
    );

    return {
      requiresOtp: false,
      user: {
        id: userId,
        fullName: user.full_name as string,
        phoneE164: (user.phone_e164 as string | null) ?? null,
        email: (user.email as string | null) ?? null,
      },
      tokens,
    };
  }

  async refresh(input: {
    refreshToken: string;
    ip?: string;
    userAgent?: string;
  }): Promise<TokenPair> {
    if (!input.refreshToken) {
      throw new UnauthorizedException('Refresh token required');
    }
    const tokenHash = hashRefreshToken(input.refreshToken);

    const lookup = await this.pool.query(
      `SELECT s.*, u.platform_role, u.status AS user_status
       FROM sika.sessions s
       JOIN sika.users u ON u.id = s.user_id
       WHERE s.refresh_token_hash = $1`,
      [tokenHash],
    );

    if (lookup.rowCount === 0) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const session = lookup.rows[0]!;
    const userId = session.user_id as string;

    if (session.revoked_at !== null) {
      await this.pool.query(
        `UPDATE sika.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId],
      );
      throw new UnauthorizedException('Refresh token reuse detected; all sessions revoked');
    }

    if (new Date(session.expires_at as string).getTime() <= Date.now()) {
      await this.pool.query(`UPDATE sika.sessions SET revoked_at = now() WHERE id = $1`, [
        session.id,
      ]);
      throw new UnauthorizedException('Refresh token expired');
    }

    if (session.user_status !== 'active') {
      throw new UnauthorizedException('Account is not active');
    }

    return withTransaction(this.pool, async (client) => {
      const rotated = await client.query(
        `UPDATE sessions SET revoked_at = now()
         WHERE id = $1 AND revoked_at IS NULL
         RETURNING id`,
        [session.id],
      );
      if (rotated.rowCount === 0) {
        throw new UnauthorizedException('Refresh token reuse detected');
      }

      return this.issueSessionTokens(client, {
        userId,
        platformRole: session.platform_role as string,
        deviceId: (session.device_id as string | null) ?? undefined,
        ip: input.ip,
        userAgent: input.userAgent,
      });
    });
  }

  async logout(refreshToken: string): Promise<void> {
    if (!refreshToken) return;
    const tokenHash = hashRefreshToken(refreshToken);
    await this.pool.query(
      `UPDATE sika.sessions SET revoked_at = now() WHERE refresh_token_hash = $1 AND revoked_at IS NULL`,
      [tokenHash],
    );
  }

  async setWalletPin(userId: string, pin: string): Promise<void> {
    if (!/^\d{4,6}$/.test(pin)) {
      throw new BadRequestException('Wallet PIN must be 4 to 6 digits');
    }
    const pinHash = await argon2.hash(pin, { type: argon2.argon2id });
    await this.pool.query(
      `UPDATE sika.users
       SET wallet_pin_hash = $1, failed_pin_count = 0, pin_locked_until = NULL
       WHERE id = $2`,
      [pinHash, userId],
    );
  }

  async verifyWalletPin(userId: string, pin: string): Promise<boolean> {
    const res = await this.pool.query(
      `SELECT wallet_pin_hash, failed_pin_count, pin_locked_until FROM sika.users WHERE id = $1`,
      [userId],
    );
    if (res.rowCount === 0 || !res.rows[0]!.wallet_pin_hash) {
      return false;
    }

    const row = res.rows[0]!;
    if (row.pin_locked_until && new Date(row.pin_locked_until as string).getTime() > Date.now()) {
      throw new HttpException(
        'Wallet PIN temporarily locked due to too many failed attempts. Try again in 30 minutes.',
        423,
      );
    }

    const ok = await argon2.verify(row.wallet_pin_hash as string, pin);
    if (!ok) {
      const updated = await this.pool.query(
        `UPDATE sika.users
         SET failed_pin_count = CASE
               WHEN pin_locked_until IS NOT NULL AND pin_locked_until <= now() THEN 1
               ELSE failed_pin_count + 1
             END,
             pin_locked_until = CASE
               WHEN (CASE WHEN pin_locked_until IS NOT NULL AND pin_locked_until <= now() THEN 1 ELSE failed_pin_count + 1 END) >= $2
               THEN now() + make_interval(mins => $3)
               ELSE NULL
             END
         WHERE id = $1
         RETURNING pin_locked_until`,
        [userId, PIN_MAX_FAILED_ATTEMPTS, PIN_LOCKOUT_MINUTES],
      );
      if (updated.rows[0]!.pin_locked_until !== null) {
        throw new HttpException(
          'Wallet PIN temporarily locked due to too many failed attempts. Try again in 30 minutes.',
          423,
        );
      }
      return false;
    }

    await this.pool.query(
      `UPDATE sika.users SET failed_pin_count = 0, pin_locked_until = NULL WHERE id = $1`,
      [userId],
    );
    return true;
  }

  async getMe(userId: string) {
    const res = await this.pool.query(
      `SELECT id, full_name, email, phone_e164, phone_verified_at, email_verified_at,
              preferred_language, platform_role, status, created_at
       FROM sika.users WHERE id = $1`,
      [userId],
    );
    if (res.rowCount === 0) {
      throw new UnauthorizedException('User not found');
    }
    const row = res.rows[0]!;
    return {
      id: row.id as string,
      fullName: row.full_name as string,
      email: (row.email as string | null) ?? null,
      phoneE164: (row.phone_e164 as string | null) ?? null,
      phoneVerifiedAt: row.phone_verified_at,
      emailVerifiedAt: row.email_verified_at,
      preferredLanguage: row.preferred_language as string,
      platformRole: row.platform_role as string,
      status: row.status as string,
      createdAt: row.created_at,
    };
  }

  verifyAccessToken(token: string): AuthenticatedUser {
    try {
      const payload = jwt.verify(token, this.config.jwtAccessSecret) as {
        sub: string;
        sid: string;
        role: string;
      };
      return {
        userId: payload.sub,
        sessionId: payload.sid,
        platformRole: payload.role,
      };
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }
  }

  private async issueSessionTokens(
    client: pg.PoolClient,
    params: {
      userId: string;
      platformRole: string;
      deviceFingerprint?: string;
      trustDevice?: boolean;
      deviceId?: string;
      ip?: string;
      userAgent?: string;
    },
  ): Promise<TokenPair> {
    let deviceId = params.deviceId ?? null;

    if (!deviceId && params.deviceFingerprint) {
      const fpHash = hashForLookup(params.deviceFingerprint, this.config.hashPepper);
      const trusted = params.trustDevice ?? false;
      const devRes = await client.query(
        `INSERT INTO devices (user_id, fingerprint_hash, trusted, last_ip)
         VALUES ($1, $2, $3, $4::inet)
         ON CONFLICT (user_id, fingerprint_hash)
         DO UPDATE SET
           trusted = devices.trusted OR EXCLUDED.trusted,
           last_seen_at = now(),
           last_ip = COALESCE(EXCLUDED.last_ip, devices.last_ip)
         RETURNING id`,
        [params.userId, fpHash, trusted, params.ip ?? null],
      );
      deviceId = devRes.rows[0]!.id as string;
    }

    const refreshToken = `sk_rt_${randomBytes(48).toString('base64url')}`;
    const refreshTokenHash = hashRefreshToken(refreshToken);

    const isOpsUser = params.platformRole !== 'none';
    const accessTtl = isOpsUser ? 30 * 60 : ACCESS_TTL_SECONDS;

    const sessionRes = await client.query(
      isOpsUser
        ? `INSERT INTO sessions (user_id, device_id, refresh_token_hash, ip, user_agent, expires_at)
           VALUES ($1, $2, $3, $4::inet, $5, now() + interval '30 minutes')
           RETURNING id`
        : `INSERT INTO sessions (user_id, device_id, refresh_token_hash, ip, user_agent, expires_at)
           VALUES ($1, $2, $3, $4::inet, $5, now() + make_interval(days => $6))
           RETURNING id`,
      isOpsUser
        ? [params.userId, deviceId, refreshTokenHash, params.ip ?? null, params.userAgent ?? null]
        : [
            params.userId,
            deviceId,
            refreshTokenHash,
            params.ip ?? null,
            params.userAgent ?? null,
            REFRESH_TTL_DAYS,
          ],
    );
    const sessionId = sessionRes.rows[0]!.id as string;

    const accessToken = jwt.sign(
      { sub: params.userId, sid: sessionId, role: params.platformRole },
      this.config.jwtAccessSecret,
      { expiresIn: accessTtl },
    );

    return {
      accessToken,
      refreshToken,
      expiresIn: accessTtl,
    };
  }
}
