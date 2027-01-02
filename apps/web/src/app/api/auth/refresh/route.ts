import { NextResponse, type NextRequest } from 'next/server';
import {
  clearSessionCookies,
  REFRESH_COOKIE,
  setSessionCookies,
  singleFlightRefresh,
  verifyCsrf,
} from '@/lib/session';

export async function POST(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return NextResponse.json({ message: 'Invalid CSRF token' }, { status: 403 });
  }

  const refreshToken = req.cookies.get(REFRESH_COOKIE)?.value;
  if (!refreshToken) {
    const res = NextResponse.json({ message: 'Session expired' }, { status: 401 });
    clearSessionCookies(res);
    return res;
  }

  const rotated = await singleFlightRefresh(refreshToken);
  if (!rotated) {
    const res = NextResponse.json({ message: 'Session expired' }, { status: 401 });
    clearSessionCookies(res);
    return res;
  }

  const res = NextResponse.json({ ok: true, expiresIn: 15 * 60 });
  setSessionCookies(res, rotated);
  return res;
}
