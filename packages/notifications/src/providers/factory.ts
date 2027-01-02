import { LogEmailProvider } from './email-log.adapter.js';
import { ResendEmailProvider } from './email-resend.adapter.js';
import { SmtpEmailProvider } from './email-smtp.adapter.js';
import { LogSmsProvider } from './sms-log.adapter.js';
import type { EmailProvider, SmsProvider } from './types.js';

export function createEmailProviderFromEnv(
  env: Record<string, string | undefined> = process.env,
): EmailProvider {
  const mode = (env.EMAIL_PROVIDER ?? 'log').trim().toLowerCase();
  const from = env.EMAIL_FROM ?? 'Sika <no-reply@sika.munpesa.com>';
  const replyTo = env.EMAIL_REPLY_TO ?? 'support@sika.munpesa.com';

  if (mode === 'log') {
    return new LogEmailProvider();
  }
  if (mode === 'smtp') {
    const host = env.SMTP_HOST?.trim();
    const port = Number(env.SMTP_PORT ?? 587);
    const user = env.SMTP_USER?.trim();
    const pass = env.SMTP_PASS;
    if (!host || !user || !pass) {
      throw new Error('SMTP email provider requires SMTP_HOST, SMTP_USER, and SMTP_PASS');
    }
    return new SmtpEmailProvider({ host, port, user, pass, from, replyTo });
  }
  if (mode === 'resend') {
    const apiKey = env.RESEND_API_KEY?.trim();
    if (!apiKey) {
      throw new Error('Resend email provider requires RESEND_API_KEY');
    }
    return new ResendEmailProvider({ apiKey, from, replyTo });
  }

  throw new Error(`Unsupported EMAIL_PROVIDER: ${mode}`);
}

export function createSmsProviderFromEnv(
  env: Record<string, string | undefined> = process.env,
): SmsProvider {
  const mode = (env.SMS_PROVIDER ?? 'log').trim().toLowerCase();
  if (mode === 'log') {
    return new LogSmsProvider();
  }
  throw new Error(`Unsupported SMS_PROVIDER: ${mode}`);
}

export function getEmailHealthStatus(
  env: Record<string, string | undefined> = process.env,
): { provider: string; configured: boolean; fromConfigured: boolean } {
  const provider = (env.EMAIL_PROVIDER ?? 'log').trim().toLowerCase();
  const fromConfigured = Boolean(env.EMAIL_FROM?.trim());

  if (provider === 'log') {
    return { provider, configured: true, fromConfigured };
  }
  if (provider === 'smtp') {
    const configured = Boolean(env.SMTP_HOST?.trim() && env.SMTP_USER?.trim() && env.SMTP_PASS);
    return { provider, configured, fromConfigured };
  }
  if (provider === 'resend') {
    const configured = Boolean(env.RESEND_API_KEY?.trim());
    return { provider, configured, fromConfigured };
  }
  return { provider, configured: false, fromConfigured };
}
