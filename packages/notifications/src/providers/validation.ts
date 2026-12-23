const EMAIL_RE = /^[^\s@<>()[\]\\,;:"']+@[^\s@<>()[\]\\,;:"']+\.[^\s@<>()[\]\\,;:"']{2,}$/;

export function assertNoHeaderInjection(value: string, field: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new Error(`Header injection blocked in ${field}`);
  }
  return value;
}

export function assertSafeEmailAddress(raw: string): string {
  const trimmed = assertNoHeaderInjection(raw, 'to').trim().toLowerCase();
  if (!trimmed || trimmed.length > 254 || !EMAIL_RE.test(trimmed)) {
    throw new Error(`Invalid email address: ${raw}`);
  }
  return trimmed;
}

export function escapeHtml(raw: unknown): string {
  const s = raw == null ? '' : String(raw);
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\//g, '&#x2F;');
}

export function maskAccountNumber(last4OrNumber: string | null | undefined): string {
  const digits = (last4OrNumber ?? '').replace(/\D/g, '');
  const tail = digits.slice(-4) || '0000';
  return `•••• ${tail}`;
}

export function maskEmailForSupport(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  const head = local.slice(0, 1);
  return `${head}***@${domain}`;
}

export function formatPesewasGhs(amountMinor: number): string {
  const abs = Math.abs(Math.trunc(amountMinor));
  const cedis = Math.floor(abs / 100);
  const pesewas = String(abs % 100).padStart(2, '0');
  const sign = amountMinor < 0 ? '-' : '';
  return `${sign}₵${cedis.toLocaleString('en-US')}.${pesewas}`;
}

/**
 * Checks whether an email address is permitted by a staging EMAIL_ALLOWLIST.
 * Supports exact addresses ("user@example.com") and domains ("@example.com" or "example.com").
 */
export function isEmailAllowedInStaging(to: string, allowlistRaw?: string): boolean {
  if (!allowlistRaw || !allowlistRaw.trim()) return false;
  const normalized = to.trim().toLowerCase();
  const domain = normalized.split('@')[1] ?? '';
  const entries = allowlistRaw
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

  for (const entry of entries) {
    if (entry === '*') return true;
    if (entry.startsWith('@') && domain === entry.slice(1)) return true;
    if (!entry.includes('@') && domain === entry) return true;
    if (entry === normalized) return true;
  }
  return false;
}

const SENSITIVE_PATTERNS: RegExp[] = [
  /GHA-\d{9}-\d/i, // Ghana Card number
  /\bsk_(live|test)_[0-9a-zA-Z]{8,}/, // API secret key
];

/**
 * Guards against accidentally embedding Ghana Card numbers or secret API keys
 * in any rendered email subject or body.
 */
export function assertNoSensitiveData(content: string, context: string): void {
  for (const pattern of SENSITIVE_PATTERNS) {
    if (pattern.test(content)) {
      throw new Error(`Sensitive data detected in email ${context}`);
    }
  }
}
