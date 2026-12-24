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
    const trustedFp = `trusted-fp-${Date.now()}`;

    const regRes = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: 'Kwame Mensah',
        phone: `0${localPhone.slice(1, 3)} ${localPhone.slice(3, 6)} ${localPhone.slice(6)}`,
        password: 'StrongPassword123!',
        deviceFingerprint: trustedFp,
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

    // Login works with 233... format from trusted device
    const loginRes = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({
        identifier: `233${localPhone.slice(1)}`,
        password: 'StrongPassword123!',
        deviceFingerprint: trustedFp,
      })
      .expect(200);
    expect(loginRes.body.requiresOtp).toBe(false);
    expect(loginRes.body.tokens.accessToken).toBeTruthy();
  });

  it('locks wallet PIN after 3 wrong attempts for 30 minutes (DB-persisted, separate from password lockout)', async () => {
    const email = `pinlock-${Date.now()}@sika.gh`;
    const fp = `pin-fp-${Date.now()}`;
    const regRes = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Esi Mansa', email, password: 'Password123!', deviceFingerprint: fp })
      .expect(201);

    const accessToken = regRes.body.tokens.accessToken as string;
    const userId = regRes.body.user.id as string;

    await request(app.getHttpServer())
      .post('/v1/auth/wallet-pin')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ pin: '4829' })
      .expect(204);

    const dbPin = await pool.query('SELECT wallet_pin_hash FROM sika.users WHERE id = $1', [userId]);
    expect(dbPin.rows[0]!.wallet_pin_hash).toMatch(/^\$argon2id\$/);

    // Correct PIN works
    await request(app.getHttpServer())
      .post('/v1/auth/wallet-pin/verify')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ pin: '4829' })
      .expect(200);

    // 2 wrong PINs -> 401
    await request(app.getHttpServer())
      .post('/v1/auth/wallet-pin/verify')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ pin: '0000' })
      .expect(401);
    await request(app.getHttpServer())
      .post('/v1/auth/wallet-pin/verify')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ pin: '1111' })
      .expect(401);

    // 3rd wrong PIN -> 423 Locked
    await request(app.getHttpServer())
      .post('/v1/auth/wallet-pin/verify')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ pin: '2222' })
      .expect(423);

    // Even after Redis flush (simulating Redis restart), PIN remains locked in DB
    await redis.flushdb();
    await request(app.getHttpServer())
      .post('/v1/auth/wallet-pin/verify')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ pin: '4829' })
      .expect(423);

    // Password login is NOT locked by PIN lockout
    await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: email, password: 'Password123!', deviceFingerprint: fp })
      .expect(200);
  });

  it('returns identical error for unknown user and wrong password (no user enumeration)', async () => {
    const email = `enum-${Date.now()}@sika.gh`;
    await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Yaw Boateng', email, password: 'RealPassword123!' })
      .expect(201);

    const unknownRes = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: `nonexistent-${Date.now()}@sika.gh`, password: 'SomePassword123!' })
      .expect(401);

    const wrongPwRes = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: email, password: 'WrongPassword123!' })
      .expect(401);

    expect(unknownRes.body.message).toBe('Invalid credentials');
    expect(wrongPwRes.body.message).toBe('Invalid credentials');
  });

  it('requires SMS OTP on login from an untrusted/new device before issuing tokens', async () => {
    const phone = `020${Math.floor(1000000 + Math.random() * 8999999)}`;
    const e164 = `+233${phone.slice(1)}`;
    const oldFp = `old-device-${Date.now()}`;
    const newFp = `new-device-${Date.now()}`;

    await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({
        fullName: 'Akosua Agyeman',
        phone,
        password: 'MyPassword123!',
        deviceFingerprint: oldFp,
      })
      .expect(201);

    // Login from new, untrusted device -> requiresOtp: true, NO tokens
    const newDeviceLogin = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({
        identifier: phone,
        password: 'MyPassword123!',
        deviceFingerprint: newFp,
      })
      .expect(200);

    expect(newDeviceLogin.body.requiresOtp).toBe(true);
    expect(newDeviceLogin.body.channel).toBe('sms');
    expect(newDeviceLogin.body.loginChallenge).toBeTruthy();
    expect(newDeviceLogin.body.tokens).toBeUndefined();

    const loginChallenge = newDeviceLogin.body.loginChallenge as string;
    const otpCode = otpDispatcher.getLastCode(e164, 'login')!;
    expect(otpCode).toMatch(/^\d{6}$/);

    // Mismatched deviceFingerprint with loginChallenge is rejected
    await request(app.getHttpServer())
      .post('/v1/auth/otp/verify')
      .send({
        destination: phone,
        purpose: 'login',
        code: otpCode,
        deviceFingerprint: 'different-device-fp',
        loginChallenge,
      })
      .expect(401);

    // Mismatched purpose with loginChallenge is rejected
    await request(app.getHttpServer())
      .post('/v1/auth/otp/verify')
      .send({
        destination: phone,
        purpose: 'reset_password',
        code: otpCode,
        deviceFingerprint: newFp,
        loginChallenge,
      })
      .expect(401);

    // Verify OTP with matching loginChallenge + newFp -> trusts the device and issues tokens
    const verifyRes = await request(app.getHttpServer())
      .post('/v1/auth/otp/verify')
      .send({
        destination: phone,
        purpose: 'login',
        code: otpCode,
        deviceFingerprint: newFp,
        loginChallenge,
      })
      .expect(200);
    expect(verifyRes.body.verified).toBe(true);
    expect(verifyRes.body.tokens.accessToken).toBeTruthy();

    // Subsequent login from newFp now succeeds directly without OTP
    const secondLogin = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({
        identifier: phone,
        password: 'MyPassword123!',
        deviceFingerprint: newFp,
      })
      .expect(200);
    expect(secondLogin.body.requiresOtp).toBe(false);
    expect(secondLogin.body.tokens.accessToken).toBeTruthy();
  });

  it('rotates refresh tokens on use, stores only hashes, and revokes all user sessions on token reuse', async () => {
    const email = `rotate-${Date.now()}@sika.gh`;
    const regRes = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Ama Serwaa', email, password: 'Password123!' })
      .expect(201);

    const rt1: string = regRes.body.tokens.refreshToken;
    const userId: string = regRes.body.user.id;

    const rawCheck = await pool.query(
      'SELECT id FROM sika.sessions WHERE refresh_token_hash = $1',
      [rt1],
    );
    expect(rawCheck.rowCount).toBe(0);

    const refresh1 = await request(app.getHttpServer())
      .post('/v1/auth/refresh')
      .send({ refreshToken: rt1 })
      .expect(200);

    const rt2: string = refresh1.body.refreshToken;
    expect(rt2).not.toBe(rt1);

    // Expire the 10s two-tab grace window before testing theft detection
    await pool.query(
      `UPDATE sika.sessions SET rotated_at = now() - interval '15 seconds' WHERE user_id = $1 AND rotated_at IS NOT NULL`,
      [userId],
    );
    const graceKeys = await redis.keys('refresh:grace:*');
    if (graceKeys.length > 0) await redis.del(...graceKeys);

    await request(app.getHttpServer())
      .post('/v1/auth/refresh')
      .send({ refreshToken: rt1 })
      .expect(401);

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

  it('locks account for 15 minutes after 5 wrong passwords (persisted in DB)', async () => {
    const email = `lockout-${Date.now()}@sika.gh`;
    const fp = `lock-fp-${Date.now()}`;
    await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Kofi Boateng', email, password: 'CorrectPassword123!', deviceFingerprint: fp })
      .expect(201);

    for (let i = 1; i <= 4; i++) {
      await request(app.getHttpServer())
        .post('/v1/auth/login')
        .send({ identifier: email, password: 'WrongPassword!', deviceFingerprint: fp })
        .expect(401);
    }

    await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: email, password: 'WrongPassword!', deviceFingerprint: fp })
      .expect(423);

    // Survives Redis flush
    await redis.flushdb();
    await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: email, password: 'CorrectPassword123!', deviceFingerprint: fp })
      .expect(423);
  });

  it('enforces OTP 6-digit hash, 5-min expiry, 5 max attempts, 3 sends/15m rate limit, and identical response for unknown destinations', async () => {
    const phone = `054${Math.floor(1000000 + Math.random() * 8999999)}`;
    const e164 = `+233${phone.slice(1)}`;

    const unknownRes = await request(app.getHttpServer())
      .post('/v1/auth/otp/request')
      .send({ destination: '0550000001', purpose: 'login' })
      .expect(200);
    expect(unknownRes.body).toEqual({ sent: true, expiresInSeconds: 300 });
    expect(otpDispatcher.getLastCode('+233550000001', 'login')).toBeUndefined();

    await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Abena Osei', phone })
      .expect(201);

    const otpReq = await request(app.getHttpServer())
      .post('/v1/auth/otp/request')
      .send({ destination: phone, purpose: 'login' })
      .expect(200);
    expect(otpReq.body).toEqual(unknownRes.body);

    const code = otpDispatcher.getLastCode(e164, 'login')!;
    expect(code).toMatch(/^\d{6}$/);

    const dbOtp = await pool.query(
      'SELECT code_hash FROM sika.otp_challenges WHERE destination = $1 ORDER BY created_at DESC LIMIT 1',
      [e164],
    );
    expect(dbOtp.rows[0]!.code_hash).not.toBe(code);

    for (let i = 0; i < 5; i++) {
      await request(app.getHttpServer())
        .post('/v1/auth/otp/verify')
        .send({ destination: phone, purpose: 'login', code: '000000' })
        .expect(401);
    }

    await request(app.getHttpServer())
      .post('/v1/auth/otp/verify')
      .send({ destination: phone, purpose: 'login', code })
      .expect(401);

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

    const validCode = otpDispatcher.getLastCode(e164, 'login')!;
    const verifyRes = await request(app.getHttpServer())
      .post('/v1/auth/otp/verify')
      .send({ destination: phone, purpose: 'login', code: validCode })
      .expect(200);

    expect(verifyRes.body.verified).toBe(true);
    expect(verifyRes.body.tokens.accessToken).toBeTruthy();

    const verifiedUser = await pool.query(
      'SELECT phone_verified_at FROM sika.users WHERE phone_e164 = $1',
      [e164],
    );
    expect(verifiedUser.rows[0]!.phone_verified_at).not.toBeNull();
  });

  it('allows two parallel refreshes within 10s grace window without revoking, and revokes all after 10s', async () => {
    const rlKeys = await redis.keys('ratelimit:auth:ip:*');
    if (rlKeys.length > 0) await redis.del(...rlKeys);

    const email = `race-${Date.now()}@sika.gh`;
    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Race Tester', email, password: 'Password123!' })
      .expect(201);
    const rt1 = reg.body.tokens.refreshToken as string;
    const userId = reg.body.user.id as string;

    const [rA, rB] = await Promise.all([
      request(app.getHttpServer()).post('/v1/auth/refresh').send({ refreshToken: rt1 }),
      request(app.getHttpServer()).post('/v1/auth/refresh').send({ refreshToken: rt1 }),
    ]);
    expect(rA.status).toBe(200);
    expect(rB.status).toBe(200);
    expect(rA.body.refreshToken).toBe(rB.body.refreshToken);

    // Expire 10s grace window -> reusing rt1 must now revoke all sessions
    await pool.query(
      `UPDATE sika.sessions SET rotated_at = now() - interval '15 seconds' WHERE user_id = $1 AND rotated_at IS NOT NULL`,
      [userId],
    );
    const graceKeys = await redis.keys('refresh:grace:*');
    if (graceKeys.length > 0) await redis.del(...graceKeys);

    await request(app.getHttpServer())
      .post('/v1/auth/refresh')
      .send({ refreshToken: rt1 })
      .expect(401);

    await request(app.getHttpServer())
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${rA.body.accessToken as string}`)
      .expect(401);
  });

  it('lists active sessions, revokes one (un-trusting its device), supports logout-all, and sends new-device SMS+email', async () => {
    const rlKeys = await redis.keys('ratelimit:auth:ip:*');
    if (rlKeys.length > 0) await redis.del(...rlKeys);

    const ts = Date.now();
    const phone = `024${String(ts).slice(-7)}`;
    const email = `sess-${ts}@sika.gh`;
    const fp1 = `fp1-${ts}`;
    const fp2 = `fp2-${ts}`;

    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .set('User-Agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/120.0.0.0')
      .send({ fullName: 'Session User', phone, email, password: 'Password123!', deviceFingerprint: fp1 })
      .expect(201);
    const tok1 = reg.body.tokens.accessToken as string;

    // Login from new device fp2 -> requires OTP, then verifyOtp sends SMS + email notification
    const login2 = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: email, password: 'Password123!', deviceFingerprint: fp2 })
      .expect(200);
    expect(login2.body.requiresOtp).toBe(true);

    const otpCode = otpDispatcher.getLastCode(`+233${phone.slice(1)}`, 'login')!;
    const ver2 = await request(app.getHttpServer())
      .post('/v1/auth/otp/verify')
      .set('User-Agent', 'SikaMobile/1.0 (iPhone; iOS 18.0)')
      .send({
        destination: phone,
        purpose: 'login',
        code: otpCode,
        deviceFingerprint: fp2,
        loginChallenge: login2.body.loginChallenge,
      })
      .expect(200);
    const tok2 = ver2.body.tokens.accessToken as string;

    const notifRes = await pool.query(
      `SELECT channel FROM sika.notifications
       WHERE user_id = $1 AND template = 'new_device_signin' ORDER BY channel`,
      [reg.body.user.id],
    );
    expect(notifRes.rows.map((r) => r.channel).sort()).toEqual(['email', 'sms']);

    const sessRes = await request(app.getHttpServer())
      .get('/v1/auth/sessions')
      .set('Authorization', `Bearer ${tok1}`)
      .expect(200);
    expect(sessRes.body).toHaveLength(2);
    const current = sessRes.body.find((s: { isCurrent: boolean }) => s.isCurrent);
    const other = sessRes.body.find((s: { isCurrent: boolean }) => !s.isCurrent);
    expect(current.deviceName).toContain('Chrome on macOS');
    expect(other.platform).toBe('ios');

    // Revoke other session -> tok2 immediately fails & fp2 is un-trusted
    await request(app.getHttpServer())
      .delete(`/v1/auth/sessions/${other.id as string}`)
      .set('Authorization', `Bearer ${tok1}`)
      .expect(204);

    await request(app.getHttpServer())
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${tok2}`)
      .expect(401);

    const relogin2 = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: email, password: 'Password123!', deviceFingerprint: fp2 })
      .expect(200);
    expect(relogin2.body.requiresOtp).toBe(true);

    // logout-all revokes remaining session
    await request(app.getHttpServer())
      .post('/v1/auth/logout-all')
      .set('Authorization', `Bearer ${tok1}`)
      .expect(204);
    await request(app.getHttpServer())
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${tok1}`)
      .expect(401);
  });

  it('revokes all sessions on password change, PIN change, and ops user suspension', async () => {
    const rlKeys = await redis.keys('ratelimit:auth:ip:*');
    if (rlKeys.length > 0) await redis.del(...rlKeys);

    const ts = Date.now();
    const email = `pwchg-${ts}@sika.gh`;
    const reg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'PW User', email, password: 'OldPassword123!' })
      .expect(201);
    const userId = reg.body.user.id as string;
    const tok = reg.body.tokens.accessToken as string;

    // Initial PIN setup keeps session active, changing existing PIN revokes all sessions
    await request(app.getHttpServer())
      .post('/v1/auth/wallet-pin')
      .set('Authorization', `Bearer ${tok}`)
      .send({ pin: '1234' })
      .expect(204);
    await request(app.getHttpServer())
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${tok}`)
      .expect(200);

    await request(app.getHttpServer())
      .post('/v1/auth/wallet-pin')
      .set('Authorization', `Bearer ${tok}`)
      .send({ pin: '5678' })
      .expect(204);
    await request(app.getHttpServer())
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${tok}`)
      .expect(401);

    // New login -> change password revokes all sessions
    const rl2 = await redis.keys('ratelimit:auth:ip:*');
    if (rl2.length > 0) await redis.del(...rl2);
    const login = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: email, password: 'OldPassword123!' })
      .expect(200);
    const otp1 = otpDispatcher.getLastCode(email, 'login')!;
    const v1 = await request(app.getHttpServer())
      .post('/v1/auth/otp/verify')
      .send({ destination: email, purpose: 'login', code: otp1, loginChallenge: login.body.loginChallenge })
      .expect(200);
    const tok2 = v1.body.tokens.accessToken as string;

    await request(app.getHttpServer())
      .post('/v1/auth/change-password')
      .set('Authorization', `Bearer ${tok2}`)
      .send({ currentPassword: 'OldPassword123!', newPassword: 'NewPassword123!' })
      .expect(204);
    await request(app.getHttpServer())
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${tok2}`)
      .expect(401);

    // Ops suspension revokes all sessions
    const login3 = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: email, password: 'NewPassword123!' })
      .expect(200);
    const otp2 = otpDispatcher.getLastCode(email, 'login')!;
    const v2 = await request(app.getHttpServer())
      .post('/v1/auth/otp/verify')
      .send({ destination: email, purpose: 'login', code: otp2, loginChallenge: login3.body.loginChallenge })
      .expect(200);
    const tok3 = v2.body.tokens.accessToken as string;

    const opsReg = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Ops Suspender', email: `opssusp-${ts}@sika.gh`, password: 'StrongPassword123!' })
      .expect(201);
    await pool.query(`UPDATE sika.users SET platform_role = 'ops_admin' WHERE id = $1`, [opsReg.body.user.id]);
    const opsLogin = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: `opssusp-${ts}@sika.gh`, password: 'StrongPassword123!' })
      .expect(200);
    const opsOtp = otpDispatcher.getLastCode(`opssusp-${ts}@sika.gh`, 'login')!;
    const opsVer = await request(app.getHttpServer())
      .post('/v1/auth/otp/verify')
      .send({ destination: `opssusp-${ts}@sika.gh`, purpose: 'login', code: opsOtp, loginChallenge: opsLogin.body.loginChallenge })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/v1/control/risk/users/${userId}/suspend`)
      .set('Authorization', `Bearer ${opsVer.body.tokens.accessToken as string}`)
      .send({ reason: 'Fraud check' })
      .expect(200);

    await request(app.getHttpServer())
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${tok3}`)
      .expect(401);
  });

  it('blocks removed team member on the very next request and enforces idle & absolute expiry', async () => {
    const rlKeys = await redis.keys('ratelimit:auth:ip:*');
    if (rlKeys.length > 0) await redis.del(...rlKeys);

    const ts = Date.now();
    const owner = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Org Owner', email: `own-${ts}@sika.gh`, password: 'StrongPassword123!' })
      .expect(201);
    const member = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ fullName: 'Team Member', email: `mem-${ts}@sika.gh`, password: 'StrongPassword123!' })
      .expect(201);

    const org = await request(app.getHttpServer())
      .post('/v1/organizations')
      .set('Authorization', `Bearer ${owner.body.tokens.accessToken as string}`)
      .send({ type: 'merchant', displayName: 'Team Removal Shop' })
      .expect(201);
    const orgId = org.body.id as string;

    await pool.query(
      `INSERT INTO sika.organization_members (organization_id, user_id, role) VALUES ($1, $2, 'finance')`,
      [orgId, member.body.user.id],
    );

    await request(app.getHttpServer())
      .get(`/v1/organizations/${orgId}/members`)
      .set('Authorization', `Bearer ${member.body.tokens.accessToken as string}`)
      .expect(200);

    await request(app.getHttpServer())
      .delete(`/v1/organizations/${orgId}/members/${member.body.user.id as string}`)
      .set('Authorization', `Bearer ${owner.body.tokens.accessToken as string}`)
      .expect(204);

    // Immediately blocked without waiting for token expiry
    await request(app.getHttpServer())
      .get(`/v1/organizations/${orgId}/members`)
      .set('Authorization', `Bearer ${member.body.tokens.accessToken as string}`)
      .expect(403);

    // Idle expiry (7 days) & absolute expiry (30 days)
    await pool.query(
      `UPDATE sika.sessions SET idle_expires_at = now() - interval '1 minute' WHERE user_id = $1`,
      [owner.body.user.id],
    );
    await request(app.getHttpServer())
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${owner.body.tokens.accessToken as string}`)
      .expect(401);
    await request(app.getHttpServer())
      .post('/v1/auth/refresh')
      .send({ refreshToken: owner.body.tokens.refreshToken as string })
      .expect(401);

    await pool.query(
      `UPDATE sika.sessions SET expires_at = now() - interval '1 minute' WHERE user_id = $1`,
      [member.body.user.id],
    );
    await request(app.getHttpServer())
      .post('/v1/auth/refresh')
      .send({ refreshToken: member.body.tokens.refreshToken as string })
      .expect(401);
  });

  it('rate-limits /v1/auth/* per IP at 30 requests per minute', async () => {
    const rlKeys = await redis.keys('ratelimit:auth:ip:*');
    if (rlKeys.length > 0) await redis.del(...rlKeys);
    for (let i = 0; i < 30; i++) {
      await request(app.getHttpServer())
        .post('/v1/auth/logout')
        .send({ refreshToken: 'nonexistent' })
        .expect(204);
    }

    await request(app.getHttpServer())
      .post('/v1/auth/logout')
      .send({ refreshToken: 'nonexistent' })
      .expect(429);
  });
});
