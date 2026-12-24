import { clearTokens, getAccessToken, getRefreshToken } from './security';

export function createIdempotencyKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export class SessionRevokedError extends Error {
  constructor(message = 'Session ended. Please sign in again.') {
    super(message);
    this.name = 'SessionRevokedError';
  }
}

export async function walletFetch<T>(
  baseUrl: string,
  path: string,
  accessToken: string,
  options: RequestInit & { idempotencyPrefix?: string; onSessionRevoked?: () => void } = {},
): Promise<T> {
  const { onSessionRevoked, idempotencyPrefix, ...fetchOpts } = options;
  const headers = new Headers(fetchOpts.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  headers.set('Content-Type', 'application/json');
  if (fetchOpts.method && fetchOpts.method.toUpperCase() !== 'GET') {
    headers.set('Idempotency-Key', createIdempotencyKey(idempotencyPrefix ?? 'mob'));
  }

  const res = await fetch(`${baseUrl}${path}`, { ...fetchOpts, headers });
  if (res.status === 401) {
    await clearTokens();
    onSessionRevoked?.();
    throw new SessionRevokedError();
  }

  const data = (await res.json()) as T & { message?: string };
  if (!res.ok) {
    throw new Error(data.message ?? `Request failed (${res.status})`);
  }
  return data;
}

export async function logoutMobile(baseUrl: string): Promise<void> {
  const [accessToken, refreshToken] = await Promise.all([getAccessToken(), getRefreshToken()]);
  try {
    if (refreshToken || accessToken) {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
      await fetch(`${baseUrl}/v1/auth/logout`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ refreshToken }),
      });
    }
  } finally {
    await clearTokens();
  }
}
