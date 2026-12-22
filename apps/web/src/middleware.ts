import { NextResponse, type NextRequest } from 'next/server';

const ACCESS_COOKIE = 'sika_access';
const REFRESH_COOKIE = 'sika_refresh';

const PROTECTED_PREFIXES = ['/dashboard', '/console', '/control', '/ops'];
const AUTH_PAGES = ['/login', '/signup', '/otp'];

export function middleware(req: NextRequest) {
  const { pathname, searchParams } = req.nextUrl;
  const hasSessionCookie =
    Boolean(req.cookies.get(ACCESS_COOKIE)?.value) ||
    Boolean(req.cookies.get(REFRESH_COOKIE)?.value);

  const isProtected = PROTECTED_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
  if (isProtected && !hasSessionCookie) {
    const url = req.nextUrl.clone();
    url.pathname = '/login';
    url.search = '?reason=session_ended';
    const redir = NextResponse.redirect(url);
    redir.headers.set('Cache-Control', 'no-store, private');
    return redir;
  }

  const isAuthPage = AUTH_PAGES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  if (isAuthPage && !searchParams.get('reason') && hasSessionCookie) {
    const url = req.nextUrl.clone();
    url.pathname = '/dashboard';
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
