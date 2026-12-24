import { NextResponse, type NextRequest } from 'next/server';
import {
  ACCESS_COOKIE,
  API_BASE_URL,
  clearSessionCookies,
  CSRF_COOKIE,
  REFRESH_COOKIE,
  verifyCsrf,
} from '@/lib/session';

export async function POST(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return NextResponse.json({ message: 'Invalid CSRF token' }, { status: 403 });
  }

  const refreshToken = req.cookies.get(REFRESH_COOKIE)?.value;
  const accessToken = req.cookies.get(ACCESS_COOKIE)?.value;
  if (refreshToken || accessToken) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    await fetch(`${API_BASE_URL}/v1/auth/logout`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ refreshToken }),
    }).catch(() => undefined);
  }

  const res = NextResponse.json({ ok: true });
  res.headers.set('Cache-Control', 'no-store, private');
  clearSessionCookies(res);
  res.cookies.delete(CSRF_COOKIE);
  return res;
}
