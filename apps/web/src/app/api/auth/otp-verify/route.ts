import { NextResponse, type NextRequest } from 'next/server';
import {
  API_BASE_URL,
  getOrCreateDeviceFingerprint,
  setSessionCookies,
  verifyCsrf,
} from '@/lib/session';

export async function POST(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return NextResponse.json({ message: 'Invalid CSRF token' }, { status: 403 });
  }

  const body = (await req.json()) as Record<string, unknown>;
  const { fp } = getOrCreateDeviceFingerprint(req);

  const apiRes = await fetch(`${API_BASE_URL}/v1/auth/otp/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, purpose: 'login', deviceFingerprint: fp }),
  });

  const data = await apiRes.json();
  if (!apiRes.ok) {
    return NextResponse.json(data, { status: apiRes.status });
  }

  const res = NextResponse.json({ verified: true });
  if (data.tokens) {
    setSessionCookies(res, data.tokens);
  }
  return res;
}
