import { NextResponse, type NextRequest } from 'next/server';
import { API_BASE_URL, setSessionCookies, verifyCsrf } from '@/lib/session';

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('token') ?? '';
  const apiRes = await fetch(
    `${API_BASE_URL}/v1/control/invite/lookup?token=${encodeURIComponent(token)}`,
  );
  const data = await apiRes.json();
  return NextResponse.json(data, { status: apiRes.status });
}

export async function POST(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return NextResponse.json({ message: 'Invalid CSRF token' }, { status: 403 });
  }
  const body = (await req.json()) as {
    action: 'send-code' | 'accept';
    token: string;
    otpCode?: string;
    password?: string;
  };

  const endpoint =
    body.action === 'send-code' ? '/v1/control/invite/send-code' : '/v1/control/invite/accept';

  const apiRes = await fetch(`${API_BASE_URL}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await apiRes.json();
  if (!apiRes.ok) {
    return NextResponse.json(data, { status: apiRes.status });
  }

  const res = NextResponse.json({ ok: true, user: data.user ?? null });
  if (data.tokens) {
    setSessionCookies(res, data.tokens);
  }
  return res;
}
