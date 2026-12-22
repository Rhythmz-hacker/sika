function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const prefix = `${name}=`;
  for (const part of document.cookie.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return decodeURIComponent(trimmed.slice(prefix.length));
    }
  }
  return null;
}

export async function ensureCsrfToken(): Promise<string> {
  const existing = readCookie('sika_csrf');
  if (existing) return existing;
  const res = await fetch('/api/auth/csrf', { credentials: 'same-origin' });
  const data = (await res.json()) as { csrfToken: string };
  return data.csrfToken;
}

export async function bffFetch<T = unknown>(
  url: string,
  init: RequestInit = {},
): Promise<{ ok: boolean; status: number; data: T }> {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);

  if (method !== 'GET' && method !== 'HEAD') {
    const csrf = await ensureCsrfToken();
    headers.set('X-CSRF-Token', csrf);
  }
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...init,
    headers,
    credentials: 'same-origin',
  });

  if (
    res.status === 401 &&
    url.startsWith('/api/proxy/') &&
    typeof window !== 'undefined' &&
    !window.location.pathname.startsWith('/login')
  ) {
    window.location.replace('/login?reason=session_ended');
  }

  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text };
  }

  return { ok: res.ok, status: res.status, data: data as T };
}
