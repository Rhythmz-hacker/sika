export function createIdempotencyKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function walletFetch<T>(
  baseUrl: string,
  path: string,
  accessToken: string,
  options: RequestInit & { idempotencyPrefix?: string } = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  headers.set('Content-Type', 'application/json');
  if (options.method && options.method.toUpperCase() !== 'GET') {
    headers.set('Idempotency-Key', createIdempotencyKey(options.idempotencyPrefix ?? 'mob'));
  }

  const res = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const data = (await res.json()) as T & { message?: string };
  if (!res.ok) {
    throw new Error(data.message ?? `Request failed (${res.status})`);
  }
  return data;
}
