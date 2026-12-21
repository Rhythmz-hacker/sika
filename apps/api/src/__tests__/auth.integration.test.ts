import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import jwt from 'jsonwebtoken';
import type pg from 'pg';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { AuthService } from '../auth/auth.service.js';
import { OtpDispatcher } from '../auth/otp.dispatcher.js';
import { PG_POOL } from '../database/database.module.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';

describe('AuthModule (Phase 2 integration)', () => {
  let app: INestApplication;
  let pool: pg.Pool;
  let redis: Redis;
  let otpDispatcher: OtpDispatcher;
  let authService: AuthService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();

    pool = moduleRef.get(PG_POOL);
    redis = moduleRef.get(REDIS_CLIENT);
    otpDispatcher = moduleRef.get(OtpDispatcher);
    authService = moduleRef.get(AuthService);
  });

  beforeEach(async () => {
    otpDispatcher.clear();
    await redis.flushdb();
  });

  afterAll(async () => {
    await app.close();
  });

  it('normalizes Ghana phone numbers to +233 E.164, hashes passwords with argon2id, and issues 15m access tokens', async () => {
    const localPhone = `024${Math.floor(1000000 + Math.random() * 8999999)}`;
    const expectedE164 = `+233${localPhone.slice(1)}`;

    const regRes = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: 'Kwame Mensah',
        phone: `0${localPhone.slice(1, 3)} ${localPhone.slice(3, 6)} ${localPhone.slice(6)}`,
        password: 'StrongPassword123!',
      })
      .expect(201);

    expect(regRes.body.user.phoneE164).toBe(expectedE164);
    expect(regRes.body.tokens.expiresIn).toBe(900);

    const decoded = jwt.decode(regRes.body.tokens.accessToken) as { exp: number; iat: number; sub: string };
    expect(decoded.exp - decoded.iat).toBe(900); // 15 minutes

    // Verify argon2id hash in DB
    const dbUser = await pool.query('SELECT password_hash FROM sika.users WHERE id = $1', [
      regRes.body.user.id,
    ]);
    expect(dbUser.rows[0]!.password_hash).toMatch(/^\$argon2id\$/);

    // /me works with Bearer token
    const meRes = await request(app.getHttpServer())
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${regRes.body.tokens.accessToken}`)
      .expect(200);
    expect(meRes.body.phoneE164).toBe(expectedE164);

    // Wallet PIN uses argon2id
    await request(app.getHttpServer())
      .post('/v1/auth/wallet-pin')
      .set('Authorization', `Bearer ${regRes.body.tokens.accessToken}`)
      .send({ pin: '4829' })
      .expect(204);

    const dbPin = await pool.query('SELECT wallet_pin_hash FROM sika.users WHERE id = $1', [
      regRes.body.user.id,
    ]);
    expect(dbPin.rows[0]!.wallet_pin_hash).toMatch(/^\$argon2id\$/);
    expect(await authService.verifyWalletPin(regRes.body.user.id, '4829')).toBe(true);
    expect(await authService.verifyWalletPin(regRes.body.user.id, '0000')).toBe(false);

    // Login works with 233... format
    await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({
        identifier: `233${localPhone.slice(1)}`,
        password: 'StrongPassword123!',
      })
      .expect(200);
  });

  it('rotates refresh tokens on use, stores only hashes, and revokes all user sessions on token reuse', async () => {
    const email = `rotate-${Date.now()}@sika.gh`;
    const regRes = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Ama Serwaa', email, password: 'Password123!' })
      .expect(201);

    const rt1: string = regRes.body.tokens.refreshToken;
    const userId: string = regRes.body.user.id;

    // Plaintext refresh token must NOT appear in sessions table
    const rawCheck = await pool.query(
      'SELECT id FROM sika.sessions WHERE refresh_token_hash = $1',
      [rt1],
    );
    expect(rawCheck.rowCount).toBe(0);

    // Rotate rt1 -> rt2
    const refresh1 = await request(app.getHttpServer())
      .post('/v1/auth/refresh')
      .send({ refreshToken: rt1 })
      .expect(200);

    const rt2: string = refresh1.body.refreshToken;
    expect(rt2).not.toBe(rt1);

    // Replay rt1 (token theft!): must fail AND revoke rt2 as well!
    await request(app.getHttpServer())
      .post('/v1/auth/refresh')
      .send({ refreshToken: rt1 })
      .expect(401);

    // Now rt2 must ALSO be rejected because all sessions for the user were revoked
    await request(app.getHttpServer())
      .post('/v1/auth/refresh')
      .send({ refreshToken: rt2 })
      .expect(401);

    const activeSessions = await pool.query(
      'SELECT id FROM sika.sessions WHERE user_id = $1 AND revoked_at IS NULL',
      [userId],
    );
    expect(activeSessions.rowCount).toBe(0);
  });

  it('locks account for 15 minutes after 5 wrong passwords', async () => {
    const email = `lockout-${Date.now()}@sika.gh`;
    await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Kofi Boateng', email, password: 'CorrectPassword123!' })
      .expect(201);

    for (let i = 1; i <= 4; i++) {
      await request(app.getHttpServer())
        .post('/v1/auth/login')
        .send({ identifier: email, password: 'WrongPassword!' })
        .expect(401);
    }

    // 5th wrong attempt triggers 423 Locked
    await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: email, password: 'WrongPassword!' })
      .expect(423);

    // Even the correct password is blocked while locked
    await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: email, password: 'CorrectPassword123!' })
      .expect(423);
  });

  it('enforces OTP 6-digit hash, 5-min expiry, 5 max attempts, 3 sends/15m rate limit, and identical response for unknown destinations', async () => {
    const phone = `054${Math.floor(1000000 + Math.random() * 8999999)}`;
    const e164 = `+233${phone.slice(1)}`;

    // Unknown phone gets identical response (no enumeration)
    const unknownRes = await request(app.getHttpServer())
      .post('/v1/auth/otp/request')
      .send({ destination: '0550000001', purpose: 'login' })
      .expect(200);
    expect(unknownRes.body).toEqual({ sent: true, expiresInSeconds: 300 });
    expect(otpDispatcher.getLastCode('+233550000001', 'login')).toBeUndefined();

    // Register user
    await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Abena Osei', phone })
      .expect(201);

    // Request OTP (1st of 3)
    const otpReq = await request(app.getHttpServer())
      .post('/v1/auth/otp/request')
      .send({ destination: phone, purpose: 'login' })
      .expect(200);
    expect(otpReq.body).toEqual(unknownRes.body);

    const code = otpDispatcher.getLastCode(e164, 'login')!;
    expect(code).toMatch(/^\d{6}$/);

    // Verify stored hashed in DB
    const dbOtp = await pool.query(
      'SELECT code_hash FROM sika.otp_challenges WHERE destination = $1 ORDER BY created_at DESC LIMIT 1',
      [e164],
    );
    expect(dbOtp.rows[0]!.code_hash).not.toBe(code);

    // 5 wrong attempts exhaust the challenge
    for (let i = 0; i < 5; i++) {
      await request(app.getHttpServer())
        .post('/v1/auth/otp/verify')
        .send({ destination: phone, purpose: 'login', code: '000000' })
        .expect(401);
    }

    // Even the right code is now rejected
    await request(app.getHttpServer())
      .post('/v1/auth/otp/verify')
      .send({ destination: phone, purpose: 'login', code })
      .expect(401);

    // Request 2nd & 3rd OTPs -> succeed; 4th -> 429 rate limited
    await request(app.getHttpServer())
      .post('/v1/auth/otp/request')
      .send({ destination: phone, purpose: 'login' })
      .expect(200);
    await request(app.getHttpServer())
      .post('/v1/auth/otp/request')
      .send({ destination: phone, purpose: 'login' })
      .expect(200);
    await request(app.getHttpServer())
      .post('/v1/auth/otp/request')
      .send({ destination: phone, purpose: 'login' })
      .expect(429);

    // Verify the 3rd OTP succeeds and issues tokens + marks phone_verified_at
    const validCode = otpDispatcher.getLastCode(e164, 'login')!;
    const verifyRes = await request(app.getHttpServer())
      .post('/v1/auth/otp/verify')
      .send({ destination: phone, purpose: 'login', code: validCode })
      .expect(200);

    expect(verifyRes.body.verified).toBe(true);
    expect(verifyRes.body.tokens.accessToken).toBeTruthy();
    expect(verifyRes.body.tokens.refreshToken).toBeTruthy();

    const verifiedUser = await pool.query(
      'SELECT phone_verified_at FROM sika.users WHERE phone_e164 = $1',
      [e164],
    );
    expect(verifiedUser.rows[0]!.phone_verified_at).not.toBeNull();
  });
});
