import { NextRequest, NextResponse } from 'next/server';
import { API_BASE_URL } from '@/lib/session';

export async function GET(req: NextRequest) {
  const action = req.nextUrl.searchParams.get('action');
  const token = req.nextUrl.searchParams.get('token') ?? '';

  if (action !== 'verify-email' && action !== 'unsubscribe') {
    return NextResponse.json({ message: 'Unsupported action' }, { status: 400 });
  }

  const upstream = await fetch(
    `${API_BASE_URL}/v1/notifications/${action}?token=${encodeURIComponent(token)}`,
  );
  const data = await upstream.json().catch(() => ({}));
  return NextResponse.json(data, { status: upstream.status });
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as {
    action?: string;
    token?: string;
    newPassword?: string;
    email?: string;
  };

  let path = '';
  if (body.action === 'password-reset-confirm') path = '/v1/notifications/password-reset/confirm';
  else if (body.action === 'password-reset-request') path = '/v1/notifications/password-reset/request';
  else return NextResponse.json({ message: 'Unsupported action' }, { status: 400 });

  const upstream = await fetch(`${API_BASE_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await upstream.json().catch(() => ({}));
  return NextResponse.json(data, { status: upstream.status });
}
