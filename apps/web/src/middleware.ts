import { NextResponse, type NextRequest } from 'next/server';

const ACCESS_COOKIE = 'sika_access';
const REFRESH_COOKIE = 'sika_refresh';

export function middleware(req: NextRequest) {
  const { pathname, searchParams } = req.nextUrl;
  const hasSessionCookie =
    Boolean(req.cookies.get(ACCESS_COOKIE)?.value) ||
    Boolean(req.cookies.get(REFRESH_COOKIE)?.value);

  // If already signed in and navigating to /login or /signup (without a forced ?reason=),
  // redirect straight to /dashboard.
  if ((pathname === '/login' || pathname === '/signup') && !searchParams.get('reason')) {
    if (hasSessionCookie) {
      const url = req.nextUrl.clone();
      url.pathname = '/dashboard';
      url.search = '';
      return NextResponse.redirect(url);
    }
  }

  // Prevent bfcache from serving stale /login or protected pages when using Back button
  const res = NextResponse.next();
  res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  return res;
}

export const config = {
  matcher: ['/login', '/signup', '/dashboard/:path*', '/ops/:path*'],
};
