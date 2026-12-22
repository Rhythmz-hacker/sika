import { NextResponse, type NextRequest } from 'next/server';
import {
  ACCESS_COOKIE,
  API_BASE_URL,
  clearSessionCookies,
  REFRESH_COOKIE,
  setSessionCookies,
  verifyCsrf,
} from '@/lib/session';

async function handleProxy(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> },
) {
  if (!verifyCsrf(req)) {
    return NextResponse.json({ message: 'Invalid CSRF token' }, { status: 403 });
  }

  const { path } = await context.params;
  const search = req.nextUrl.search;
  const targetUrl = `${API_BASE_URL}/v1/${path.join('/')}${search}`;

  let accessToken = req.cookies.get(ACCESS_COOKIE)?.value;
  const refreshToken = req.cookies.get(REFRESH_COOKIE)?.value;

  if (!accessToken && !refreshToken) {
    return NextResponse.json({ message: 'Not authenticated' }, { status: 401 });
  }

  const rawBody =
    req.method !== 'GET' && req.method !== 'HEAD' ? await req.arrayBuffer() : undefined;
  const contentType = req.headers.get('content-type');

  const doForward = (token: string | undefined) => {
    const headers = new Headers();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    if (contentType) headers.set('Content-Type', contentType);
    return fetch(targetUrl, {
      method: req.method,
      headers,
      body: rawBody ? Buffer.from(rawBody) : undefined,
    });
  };

  let apiRes = await doForward(accessToken);
  let rotatedTokens: { accessToken: string; refreshToken: string } | null = null;

  if (apiRes.status === 401 && refreshToken) {
    const refRes = await fetch(`${API_BASE_URL}/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });
    if (refRes.ok) {
      rotatedTokens = (await refRes.json()) as { accessToken: string; refreshToken: string };
      accessToken = rotatedTokens.accessToken;
      apiRes = await doForward(accessToken);
    } else {
      const res = NextResponse.json({ message: 'Session expired' }, { status: 401 });
      clearSessionCookies(res);
      return res;
    }
  }

  const text = await apiRes.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { message: text };
  }

  const res = NextResponse.json(json, { status: apiRes.status });
  if (rotatedTokens) {
    setSessionCookies(res, rotatedTokens);
  }
  return res;
}

export const GET = handleProxy;
export const POST = handleProxy;
export const PUT = handleProxy;
export const PATCH = handleProxy;
export const DELETE = handleProxy;
