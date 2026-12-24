import { jwtVerify } from 'jose';
import { NextResponse, type NextRequest } from 'next/server';

const ACCESS_COOKIE = 'sika_access';
const REFRESH_COOKIE = 'sika_refresh';

const PROTECTED_PREFIXES = ['/dashboard', '/console', '/control', '/ops'];
const AUTH_PAGES = ['/login', '/signup', '/otp'];

function getJwtSecret(): Uint8Array {
  const raw =
    process.env.JWT_ACCESS_SECRET ?? 'sika-dev-jwt-access-secret-change-in-production';
  return new TextEncoder().encode(raw);
}

async function verifyJwt(
  token: string | undefined,
): Promise<{ valid: boolean; platformRole?: string }> {
  if (!token) return { valid: false };
  try {
    const { payload } = await jwtVerify(token, getJwtSecret());
    const roleClaim =
      typeof payload.role === 'string'
        ? payload.role
        : typeof payload.platformRole === 'string'
          ? payload.platformRole
          : 'none';
    return {
      valid: true,
      platformRole: roleClaim,
    };
  } catch {
    return { valid: false };
  }
}

export async function middleware(req: NextRequest) {
  const { pathname, searchParams } = req.nextUrl;
  if (pathname === '/ops' || pathname.startsWith('/ops/')) {
    const url = req.nextUrl.clone();
    url.pathname = '/control';
    url.search = '';
    const redir = NextResponse.redirect(url);
    redir.headers.set('Cache-Control', 'no-store, private');
    return redir;
  }
  if (pathname === '/control/invite' || pathname.startsWith('/control/invite/')) {
    const res = NextResponse.next();
    res.headers.set('Cache-Control', 'no-store, private');
    return res;
  }
  const accessToken = req.cookies.get(ACCESS_COOKIE)?.value;
  const refreshToken = req.cookies.get(REFRESH_COOKIE)?.value;

  const isProtected = PROTECTED_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
  const isAuthPage = AUTH_PAGES.some((p) => pathname === p || pathname.startsWith(`${p}/`));

  const jwtStatus = await verifyJwt(accessToken);
  const isValidAccess = jwtStatus.valid;

  if (isProtected && !isValidAccess) {
    // If access token is missing/expired but refresh token exists, attempt server-side refresh
    if (refreshToken) {
      const apiBase =
        process.env.API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://127.0.0.1:4000';
      try {
        const refRes = await fetch(`${apiBase}/v1/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken }),
        });
        if (refRes.ok) {
          const rotated = (await refRes.json()) as { accessToken: string; refreshToken: string };
          const res = NextResponse.next();
          res.headers.set('Cache-Control', 'no-store, private');
          const isProd = process.env.NODE_ENV === 'production';
          const cookieDomain = process.env.COOKIE_DOMAIN?.trim() || undefined;
          const domainOpt = cookieDomain ? { domain: cookieDomain } : {};
          res.cookies.set(ACCESS_COOKIE, rotated.accessToken, {
            httpOnly: true,
            secure: isProd,
            sameSite: 'strict',
            path: '/',
            maxAge: 15 * 60,
            ...domainOpt,
          });
          res.cookies.set(REFRESH_COOKIE, rotated.refreshToken, {
            httpOnly: true,
            secure: isProd,
            sameSite: 'strict',
            path: '/',
            maxAge: 30 * 24 * 60 * 60,
            ...domainOpt,
          });
          return res;
        }
      } catch {
        // fall through to redirect
      }
    }

    const url = req.nextUrl.clone();
    url.pathname = '/login';
    url.search = '?reason=session_ended';
    const redir = NextResponse.redirect(url);
    redir.headers.set('Cache-Control', 'no-store, private');
    redir.cookies.delete(ACCESS_COOKIE);
    redir.cookies.delete(REFRESH_COOKIE);
    return redir;
  }

  if ((pathname === '/control' || pathname.startsWith('/control/')) && isValidAccess) {
    if (!jwtStatus.platformRole || jwtStatus.platformRole === 'none') {
      const url = req.nextUrl.clone();
      url.pathname = '/dashboard';
      url.search = '';
      const redir = NextResponse.redirect(url);
      redir.headers.set('Cache-Control', 'no-store, private');
      return redir;
    }
  }

  if (isAuthPage && !searchParams.get('reason') && isValidAccess) {
    const isStaff = Boolean(jwtStatus.platformRole && jwtStatus.platformRole !== 'none');
    const url = req.nextUrl.clone();
    url.pathname = isStaff ? '/control' : '/dashboard';
    url.search = '';
    const redir = NextResponse.redirect(url);
    redir.headers.set('Cache-Control', 'no-store, private');
    return redir;
  }

  const res = NextResponse.next();
  res.headers.set('Cache-Control', 'no-store, private');
  return res;
}

export const config = {
  matcher: [
    '/login',
    '/signup',
    '/otp',
    '/dashboard',
    '/dashboard/:path*',
    '/console',
    '/console/:path*',
    '/control',
    '/control/:path*',
    '/ops',
    '/ops/:path*',
    '/api/proxy/:path*',
    '/api/auth/:path*',
  ],
};
