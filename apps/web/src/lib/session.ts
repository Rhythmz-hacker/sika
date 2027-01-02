import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextRequest, NextResponse } from 'next/server';

export const API_BASE_URL =
  process.env.API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://127.0.0.1:4000';

export const ACCESS_COOKIE = 'sika_access';
export const REFRESH_COOKIE = 'sika_refresh';
export const CSRF_COOKIE = 'sika_csrf';
export const DEVICE_COOKIE = 'sika_device';

const IS_PROD = process.env.NODE_ENV === 'production';
const COOKIE_DOMAIN = process.env.COOKIE_DOMAIN?.trim() || undefined;

const inflightRefreshes = new Map<
  string,
  Promise<{ accessToken: string; refreshToken: string } | null>
>();

/**
 * Single-flight refresh per refresh token so two browser tabs refreshing
 * concurrently share one /v1/auth/refresh call instead of racing.
 */
export async function singleFlightRefresh(
  refreshToken: string,
): Promise<{ accessToken: string; refreshToken: string } | null> {
  const existing = inflightRefreshes.get(refreshToken);
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    try {
      const refRes = await fetch(`${API_BASE_URL}/v1/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      });
      if (!refRes.ok) return null;
      return (await refRes.json()) as { accessToken: string; refreshToken: string };
    } catch {
      return null;
    } finally {
      inflightRefreshes.delete(refreshToken);
    }
  })();

  inflightRefreshes.set(refreshToken, promise);
  return promise;
}

export function setSessionCookies(
  res: NextResponse,
  tokens: { accessToken: string; refreshToken: string },
) {
  const domainOpt = COOKIE_DOMAIN ? { domain: COOKIE_DOMAIN } : {};
  res.cookies.set(ACCESS_COOKIE, tokens.accessToken, {
    httpOnly: true,
    secure: IS_PROD,
    sameSite: 'strict',
    path: '/',
    maxAge: 15 * 60,
    ...domainOpt,
  });
  res.cookies.set(REFRESH_COOKIE, tokens.refreshToken, {
    httpOnly: true,
    secure: IS_PROD,
    sameSite: 'strict',
    path: '/',
    maxAge: 30 * 24 * 60 * 60,
    ...domainOpt,
  });
  const csrfToken = randomBytes(24).toString('hex');
  res.cookies.set(CSRF_COOKIE, csrfToken, {
    httpOnly: false,
    secure: IS_PROD,
    sameSite: 'strict',
    path: '/',
    maxAge: 30 * 24 * 60 * 60,
    ...domainOpt,
  });
  return csrfToken;
}

export function clearSessionCookies(res: NextResponse) {
  const domainOpt = COOKIE_DOMAIN ? { domain: COOKIE_DOMAIN } : {};
  res.cookies.delete({ name: ACCESS_COOKIE, path: '/', ...domainOpt });
  res.cookies.delete({ name: REFRESH_COOKIE, path: '/', ...domainOpt });
}

export function getOrCreateDeviceFingerprint(req: NextRequest): { fp: string; isNew: boolean } {
  const existing = req.cookies.get(DEVICE_COOKIE)?.value;
  if (existing) return { fp: existing, isNew: false };
  return { fp: `web_${randomBytes(16).toString('hex')}`, isNew: true };
}

export function verifyCsrf(req: NextRequest): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  const origin = req.headers.get('origin');
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost !== host) return false;
    } catch {
      return false;
    }
  }

  const cookieToken = req.cookies.get(CSRF_COOKIE)?.value;
  const headerToken = req.headers.get('x-csrf-token');
  if (!cookieToken || !headerToken) return false;

  const a = Buffer.from(cookieToken, 'utf8');
  const b = Buffer.from(headerToken, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
