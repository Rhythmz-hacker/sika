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
import { CURRENT_LEGAL_VERSIONS, hashForLookup, normalizeGhanaPhone } from '@sika/shared';
import { loadConfig } from '../config.js';
import { PG_POOL } from '../database/database.module.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import { OtpDispatcher } from './otp.dispatcher.js';
import type { AuthenticatedUser, OtpChannel, OtpPurpose, TokenPair } from './auth.types.js';

const ACCESS_TTL_SECONDS = 15 * 60; // 15 minutes
const REFRESH_TTL_DAYS = 30;
const WEB_IDLE_TTL_DAYS = 7;
const REFRESH_GRACE_SECONDS = 10;
const OTP_TTL_SECONDS = 5 * 60; // 5 minutes
const OTP_MAX_ATTEMPTS = 5;
const OTP_RATE_LIMIT_MAX = 3;
const OTP_RATE_LIMIT_WINDOW_SECONDS = 15 * 60; // 15 minutes
const LOGIN_MAX_FAILED_ATTEMPTS = 5;
const LOGIN_LOCKOUT_MINUTES = 15;
const PIN_MAX_FAILED_ATTEMPTS = 3;
const PIN_LOCKOUT_MINUTES = 30;

function parseDeviceInfo(userAgent?: string, ip?: string, sessionKindOverride?: 'web' | 'mobile') {
  const ua = userAgent ?? '';
  let platform: 'web' | 'ios' | 'android' = 'web';
  if (/iphone|ipad|ipod|cfnetwork|darwin/i.test(ua)) platform = 'ios';
  else if (/android|okhttp/i.test(ua)) platform = 'android';

  const isMobileApp = sessionKindOverride === 'mobile' || /sika-mobile|expo|okhttp|cfnetwork/i.test(ua);
  const sessionKind: 'web' | 'mobile' = isMobileApp ? 'mobile' : 'web';

  let browser = 'Browser';
  if (/sika-mobile|expo/i.test(ua)) browser = 'Sika Mobile';
  else if (/edg\//i.test(ua)) browser = 'Edge';
  else if (/chrome|crios/i.test(ua)) browser = 'Chrome';
  else if (/firefox|fxios/i.test(ua)) browser = 'Firefox';
  else if (/safari/i.test(ua)) browser = 'Safari';

  let os = 'Unknown OS';
  if (/mac os x|macintosh/i.test(ua)) os = 'macOS';
  else if (/windows/i.test(ua)) os = 'Windows';
  else if (/iphone|ipad/i.test(ua)) os = 'iOS';
  else if (/android/i.test(ua)) os = 'Android';
  else if (/linux/i.test(ua)) os = 'Linux';

  const deviceName = ua ? `${browser} on ${os}` : 'Unknown device';

  const cleanIp = (ip ?? '').replace(/^::ffff:/, '');
  let locationApprox = 'Accra, GH';
  if (
    !cleanIp ||
    cleanIp === '127.0.0.1' ||
    cleanIp === '::1' ||
    cleanIp.startsWith('10.') ||
    cleanIp.startsWith('192.168.') ||
    cleanIp.startsWith('172.')
  ) {
    locationApprox = 'Local / Private Network';
  }

  return { deviceName, platform, sessionKind, locationApprox };
}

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
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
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
    acceptedTermsVersion?: string;
    acceptedPrivacyVersion?: string;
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
        if (user.email) {
          const verifyToken = await this.notifications.createActionToken(client, {
            userId: user.id as string,
            purpose: 'verify_email',
            ttlSeconds: 24 * 60 * 60,
          });
          await this.notifications.enqueueEmail(client, {
            to: user.email as string,
            template: 'verify_email',
            data: {
              fullName: user.full_name as string,
              verifyUrl: `${this.notifications.getAppBaseUrl()}/verify-email?token=${verifyToken}`,
            },
            userId: user.id as string,
            eventId: `register:${user.id}`,
          });
        }
        if (input.acceptedTermsVersion) {
          await client.query(
            `INSERT INTO sika.terms_acceptances (user_id, document, version, ip, user_agent)
             VALUES ($1, 'terms', $2, $3::inet, $4)`,
            [user.id, input.acceptedTermsVersion, input.ip ?? null, input.userAgent ?? null],
          );
        }
        if (input.acceptedPrivacyVersion) {
          await client.query(
            `INSERT INTO sika.terms_acceptances (user_id, document, version, ip, user_agent)
             VALUES ($1, 'privacy', $2, $3::inet, $4)`,
            [user.id, input.acceptedPrivacyVersion, input.ip ?? null, input.userAgent ?? null],
          );
        }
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
          `SELECT id, full_name, email, phone_e164, platform_role, status FROM users WHERE id = $1`,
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

        if (input.purpose === 'login') {
          const devInfo = parseDeviceInfo(input.userAgent, input.ip);
          const vars = JSON.stringify({
            title: 'New sign-in to your Sika account',
            deviceName: devInfo.deviceName,
            platform: devInfo.platform,
            locationApprox: devInfo.locationApprox,
          });
          if (user.phone_e164) {
            await client.query(
              `INSERT INTO sika.notifications (user_id, channel, destination, template, variables)
               VALUES ($1, 'sms', $2, 'new_device_signin', $3::jsonb)`,
              [user.id, user.phone_e164, vars],
            );
          }
          if (user.email) {
            await this.notifications.enqueueEmail(client, {
              to: user.email as string,
              template: 'new_device_signin',
              data: {
                fullName: user.full_name as string,
                device: devInfo.deviceName,
                location: devInfo.locationApprox,
                time: new Date().toUTCString(),
                notYouUrl: `${this.notifications.getAppBaseUrl()}/dashboard/settings/security`,
              },
              userId: user.id as string,
            });
          }
        }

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

    const role = user.platform_role as string;
    const isOpsUser = role !== 'none' && role !== 'super_admin';
    if (role !== 'super_admin' && (isOpsUser || !deviceTrusted)) {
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

    const result = await withTransaction(this.pool, async (client) => {
      const lookup = await client.query(
        `SELECT s.*, u.platform_role, u.status AS user_status
         FROM sika.sessions s
         JOIN sika.users u ON u.id = s.user_id
         WHERE s.refresh_token_hash = $1
         FOR UPDATE OF s`,
        [tokenHash],
      );

      if (lookup.rowCount === 0) {
        throw new UnauthorizedException('Invalid refresh token');
      }

      const session = lookup.rows[0]!;
      const userId = session.user_id as string;

      if (session.revoked_at !== null) {
        // Allow a 10-second grace window when two tabs refresh the same rotated token simultaneously
        if (session.replaced_by_session_id && session.rotated_at) {
          const elapsedMs = Date.now() - new Date(session.rotated_at as string).getTime();
          if (elapsedMs <= REFRESH_GRACE_SECONDS * 1000) {
            const cached = await this.redis.get(`refresh:grace:${session.id as string}`);
            if (cached) {
              const repCheck = await client.query(
                `SELECT revoked_at FROM sika.sessions WHERE id = $1`,
                [session.replaced_by_session_id],
              );
              if (repCheck.rowCount && repCheck.rows[0]!.revoked_at === null) {
                return { tokens: JSON.parse(cached) as TokenPair, rotatedFromSessionId: null };
              }
            }
          }
        }

        await client.query(
          `UPDATE sika.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
          [userId],
        );
        return { tokens: null, rotatedFromSessionId: null, error: 'Refresh token reuse detected; all sessions revoked' };
      }

      if (new Date(session.expires_at as string).getTime() <= Date.now()) {
        await client.query(`UPDATE sika.sessions SET revoked_at = now() WHERE id = $1`, [
          session.id,
        ]);
        return { tokens: null, rotatedFromSessionId: null, error: 'Refresh token expired' };
      }

      if (
        session.idle_expires_at &&
        new Date(session.idle_expires_at as string).getTime() <= Date.now()
      ) {
        await client.query(`UPDATE sika.sessions SET revoked_at = now() WHERE id = $1`, [
          session.id,
        ]);
        return { tokens: null, rotatedFromSessionId: null, error: 'Session expired due to inactivity' };
      }

      if (session.user_status !== 'active') {
        return { tokens: null, rotatedFromSessionId: null, error: 'Account is not active' };
      }

      await client.query(
        `UPDATE sessions SET revoked_at = now(), rotated_at = now() WHERE id = $1`,
        [session.id],
      );

      const issued = await this.issueSessionTokens(client, {
        userId,
        platformRole: session.platform_role as string,
        deviceId: (session.device_id as string | null) ?? undefined,
        sessionKind: (session.session_kind as 'web' | 'mobile' | undefined) ?? undefined,
        ip: input.ip,
        userAgent: input.userAgent,
      });

      const newPayload = jwt.decode(issued.accessToken) as { sid: string };
      await client.query(
        `UPDATE sessions SET replaced_by_session_id = $1 WHERE id = $2`,
        [newPayload.sid, session.id],
      );

      await this.redis.set(
        `refresh:grace:${session.id as string}`,
        JSON.stringify(issued),
        'EX',
        REFRESH_GRACE_SECONDS,
      );

      return { tokens: issued, rotatedFromSessionId: session.id as string };
    });

    if (!result.tokens) {
      throw new UnauthorizedException(result.error ?? 'Invalid refresh token');
    }
    return result.tokens;
  }

  async logout(refreshToken?: string, sessionId?: string): Promise<void> {
    if (refreshToken) {
      const tokenHash = hashRefreshToken(refreshToken);
      await this.pool.query(
        `UPDATE sika.sessions SET revoked_at = now() WHERE refresh_token_hash = $1 AND revoked_at IS NULL`,
        [tokenHash],
      );
    }
    if (sessionId) {
      await this.pool.query(
        `UPDATE sika.sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`,
        [sessionId],
      );
    }
  }

  async logoutAll(userId: string): Promise<void> {
    await this.pool.query(
      `UPDATE sika.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId],
    );
  }

  async listSessions(userId: string, currentSessionId: string) {
    const res = await this.pool.query(
      `SELECT id, device_id, device_name, platform, location_approx, session_kind,
              created_at, last_active_at, expires_at
       FROM sika.sessions
       WHERE user_id = $1
         AND revoked_at IS NULL
         AND expires_at > now()
         AND (idle_expires_at IS NULL OR idle_expires_at > now())
       ORDER BY last_active_at DESC`,
      [userId],
    );
    return res.rows.map((r) => ({
      id: r.id as string,
      deviceId: (r.device_id as string | null) ?? null,
      deviceName: (r.device_name as string | null) ?? 'Unknown device',
      platform: (r.platform as string | null) ?? 'web',
      locationApprox: (r.location_approx as string | null) ?? 'Accra, GH',
      sessionKind: r.session_kind as string,
      createdAt: r.created_at,
      lastActiveAt: r.last_active_at,
      expiresAt: r.expires_at,
      isCurrent: r.id === currentSessionId,
    }));
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const res = await client.query(
        `UPDATE sika.sessions SET revoked_at = now()
         WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
         RETURNING device_id`,
        [sessionId, userId],
      );
      const deviceId = res.rows[0]?.device_id as string | null | undefined;
      if (deviceId) {
        await client.query(
          `UPDATE sika.devices SET trusted = false WHERE id = $1 AND user_id = $2`,
          [deviceId, userId],
        );
      }
    });
  }

  async changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
    if (!newPassword || newPassword.length < 8) {
      throw new BadRequestException('New password must be at least 8 characters');
    }
    const uRes = await this.pool.query(
      `SELECT password_hash FROM sika.users WHERE id = $1`,
      [userId],
    );
    if (uRes.rowCount === 0 || !uRes.rows[0]!.password_hash) {
      throw new UnauthorizedException('Invalid credentials');
    }
    const valid = await argon2.verify(uRes.rows[0]!.password_hash as string, currentPassword);
    if (!valid) {
      throw new UnauthorizedException('Current password is incorrect');
    }
    const newHash = await argon2.hash(newPassword, { type: argon2.argon2id });
    await withTransaction(this.pool, async (client) => {
      const updated = await client.query<{ email: string | null; full_name: string }>(
        `UPDATE sika.users SET password_hash = $1 WHERE id = $2 RETURNING email, full_name`,
        [newHash, userId],
      );
      await client.query(
        `UPDATE sika.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId],
      );
      const u = updated.rows[0];
      if (u?.email) {
        await this.notifications.enqueueEmail(client, {
          to: u.email,
          template: 'password_changed',
          data: {
            fullName: u.full_name,
            changedAt: new Date().toUTCString(),
            securityUrl: `${this.notifications.getAppBaseUrl()}/dashboard/settings/security`,
          },
          userId,
        });
      }
    });
  }

  async validateActiveSession(sessionId: string, userId: string): Promise<void> {
    const res = await this.pool.query(
      `SELECT s.id, s.revoked_at, s.expires_at, s.idle_expires_at, s.session_kind, u.status AS user_status
       FROM sika.sessions s
       JOIN sika.users u ON u.id = s.user_id
       WHERE s.id = $1 AND s.user_id = $2`,
      [sessionId, userId],
    );
    if (res.rowCount === 0) {
      throw new UnauthorizedException('Session not found');
    }
    const s = res.rows[0]!;
    if (s.revoked_at !== null || s.user_status !== 'active') {
      throw new UnauthorizedException('Session has been revoked');
    }
    if (new Date(s.expires_at as string).getTime() <= Date.now()) {
      throw new UnauthorizedException('Session expired');
    }
    if (s.idle_expires_at && new Date(s.idle_expires_at as string).getTime() <= Date.now()) {
      await this.pool.query(`UPDATE sika.sessions SET revoked_at = now() WHERE id = $1`, [sessionId]);
      throw new UnauthorizedException('Session expired due to inactivity');
    }
    // Slide last_active_at and 7-day idle window for web sessions
    await this.pool.query(
      s.session_kind === 'web'
        ? `UPDATE sika.sessions
           SET last_active_at = now(),
               idle_expires_at = LEAST(expires_at, now() + make_interval(days => $2))
           WHERE id = $1`
        : `UPDATE sika.sessions SET last_active_at = now() WHERE id = $1`,
      s.session_kind === 'web' ? [sessionId, WEB_IDLE_TTL_DAYS] : [sessionId],
    );
  }

  async setWalletPin(userId: string, pin: string, otpCode?: string): Promise<void> {
    if (!/^\d{4,6}$/.test(pin)) {
      throw new BadRequestException('Wallet PIN must be 4 to 6 digits');
    }
    const existing = await this.pool.query(
      `SELECT wallet_pin_hash, pin_reset_required, phone_e164 FROM sika.users WHERE id = $1`,
      [userId],
    );
    const row = existing.rows[0];
    if (!row) {
      throw new UnauthorizedException('User not found');
    }
    if (row.pin_reset_required) {
      if (!otpCode?.trim() || !row.phone_e164) {
        throw new BadRequestException('SMS OTP verification is required to set a new PIN after reset');
      }
      await this.verifyOtp({
        destination: row.phone_e164 as string,
        purpose: 'wallet_pin_reset',
        code: otpCode.trim(),
      });
    }
    const hadPin = Boolean(row.wallet_pin_hash);
    const pinHash = await argon2.hash(pin, { type: argon2.argon2id });
    await withTransaction(this.pool, async (client) => {
      await client.query(
        `UPDATE sika.users
         SET wallet_pin_hash = $1, failed_pin_count = 0, pin_locked_until = NULL, pin_reset_required = false
         WHERE id = $2`,
        [pinHash, userId],
      );
      if (hadPin) {
        await client.query(
          `UPDATE sika.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
          [userId],
        );
      }
    });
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
      `SELECT u.id, u.full_name, u.email, u.phone_e164, u.phone_verified_at, u.email_verified_at,
              u.preferred_language, u.platform_role, u.status, u.created_at,
              COALESCE(array_agg(sr.role::text) FILTER (WHERE sr.role IS NOT NULL), '{}') AS staff_roles
       FROM sika.users u
       LEFT JOIN sika.staff_roles sr ON sr.user_id = u.id
       WHERE u.id = $1
       GROUP BY u.id`,
      [userId],
    );
    if (res.rowCount === 0) {
      throw new UnauthorizedException('User not found');
    }
    const row = res.rows[0]!;
    const roleSet = new Set<string>(((row.staff_roles as string[]) ?? []).filter((r) => r && r !== 'none'));
    if (row.platform_role && row.platform_role !== 'none') roleSet.add(row.platform_role as string);
    return {
      id: row.id as string,
      fullName: row.full_name as string,
      email: (row.email as string | null) ?? null,
      phoneE164: (row.phone_e164 as string | null) ?? null,
      phoneVerifiedAt: row.phone_verified_at,
      emailVerifiedAt: row.email_verified_at,
      preferredLanguage: row.preferred_language as string,
      platformRole: row.platform_role as string,
      platformRoles: Array.from(roleSet),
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
      sessionKind?: 'web' | 'mobile';
      ip?: string;
      userAgent?: string;
    },
  ): Promise<TokenPair> {
    const devInfo = parseDeviceInfo(params.userAgent, params.ip, params.sessionKind);
    let deviceId = params.deviceId ?? null;

    if (!deviceId && params.deviceFingerprint) {
      const fpHash = hashForLookup(params.deviceFingerprint, this.config.hashPepper);
      const trusted = params.trustDevice ?? false;
      const devRes = await client.query(
        `INSERT INTO devices (user_id, fingerprint_hash, platform, trusted, last_ip)
         VALUES ($1, $2, $3, $4, $5::inet)
         ON CONFLICT (user_id, fingerprint_hash)
         DO UPDATE SET
           trusted = devices.trusted OR EXCLUDED.trusted,
           platform = COALESCE(EXCLUDED.platform, devices.platform),
           last_seen_at = now(),
           last_ip = COALESCE(EXCLUDED.last_ip, devices.last_ip)
         RETURNING id`,
        [params.userId, fpHash, devInfo.platform, trusted, params.ip ?? null],
      );
      deviceId = devRes.rows[0]!.id as string;
    }

    const refreshToken = `sk_rt_${randomBytes(48).toString('base64url')}`;
    const refreshTokenHash = hashRefreshToken(refreshToken);

    const isOpsUser = params.platformRole !== 'none';
    const accessTtl = isOpsUser ? 30 * 60 : ACCESS_TTL_SECONDS;
    const effectiveKind = isOpsUser ? 'ops' : devInfo.sessionKind;

    const sessionRes = await client.query(
      isOpsUser
        ? `INSERT INTO sessions
             (user_id, device_id, refresh_token_hash, ip, user_agent, expires_at, idle_expires_at, session_kind, device_name, platform, location_approx)
           VALUES ($1, $2, $3, $4::inet, $5, now() + interval '30 minutes', now() + interval '30 minutes', 'ops', $6, $7, $8)
           RETURNING id`
        : `INSERT INTO sessions
             (user_id, device_id, refresh_token_hash, ip, user_agent, expires_at, idle_expires_at, session_kind, device_name, platform, location_approx)
           VALUES ($1, $2, $3, $4::inet, $5, now() + make_interval(days => $6), now() + make_interval(days => $7), $8, $9, $10, $11)
           RETURNING id`,
      isOpsUser
        ? [
            params.userId,
            deviceId,
            refreshTokenHash,
            params.ip ?? null,
            params.userAgent ?? null,
            devInfo.deviceName,
            devInfo.platform,
            devInfo.locationApprox,
          ]
        : [
            params.userId,
            deviceId,
            refreshTokenHash,
            params.ip ?? null,
            params.userAgent ?? null,
            REFRESH_TTL_DAYS,
            effectiveKind === 'mobile' ? REFRESH_TTL_DAYS : WEB_IDLE_TTL_DAYS,
            effectiveKind,
            devInfo.deviceName,
            devInfo.platform,
            devInfo.locationApprox,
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

  async getLegalStatus(userId: string) {
    const res = await this.pool.query<{ document: string; version: string }>(
      `SELECT DISTINCT ON (document) document, version
       FROM sika.terms_acceptances
       WHERE user_id = $1 AND document IN ('terms', 'privacy')
       ORDER BY document, accepted_at DESC`,
      [userId],
    );
    const byDoc = new Map(res.rows.map((r) => [r.document, r.version]));
    const missing: string[] = [];
    if (byDoc.get('terms') !== CURRENT_LEGAL_VERSIONS.terms) missing.push('terms');
    if (byDoc.get('privacy') !== CURRENT_LEGAL_VERSIONS.privacy) missing.push('privacy');
    return {
      currentVersions: CURRENT_LEGAL_VERSIONS,
      needsReaccept: missing.length > 0,
      missing,
    };
  }

  async acceptLegalVersions(userId: string, ip?: string, userAgent?: string) {
    await withTransaction(this.pool, async (client) => {
      await client.query(
        `INSERT INTO sika.terms_acceptances (user_id, document, version, ip, user_agent)
         VALUES ($1, 'terms', $2, $3::inet, $4), ($1, 'privacy', $5, $3::inet, $4)`,
        [
          userId,
          CURRENT_LEGAL_VERSIONS.terms,
          ip ?? null,
          userAgent ?? null,
          CURRENT_LEGAL_VERSIONS.privacy,
        ],
      );
    });
    return { accepted: true, versions: CURRENT_LEGAL_VERSIONS };
  }
}
