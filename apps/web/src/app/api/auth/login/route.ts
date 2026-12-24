import { NextResponse, type NextRequest } from 'next/server';
import {
  API_BASE_URL,
  DEVICE_COOKIE,
  getOrCreateDeviceFingerprint,
  setSessionCookies,
  verifyCsrf,
} from '@/lib/session';

export async function POST(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return NextResponse.json({ message: 'Invalid CSRF token' }, { status: 403 });
  }

  const body = (await req.json()) as Record<string, unknown>;
  const { fp, isNew } = getOrCreateDeviceFingerprint(req);

  const apiRes = await fetch(`${API_BASE_URL}/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, deviceFingerprint: fp }),
  });

  const data = await apiRes.json();
  if (!apiRes.ok) {
    return NextResponse.json(data, { status: apiRes.status });
  }

  if (data.requiresOtp) {
    const res = NextResponse.json({
      requiresOtp: true,
      channel: data.channel,
      expiresInSeconds: data.expiresInSeconds,
      loginChallenge: data.loginChallenge,
    });
    if (isNew) {
      res.cookies.set(DEVICE_COOKIE, fp, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        path: '/',
        maxAge: 365 * 24 * 60 * 60,
      });
    }
    return res;
  }

  const res = NextResponse.json({ requiresOtp: false, user: data.user });
  setSessionCookies(res, data.tokens);
  return res;
}
