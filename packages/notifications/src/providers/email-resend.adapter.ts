import type { EmailProvider, EmailSendInput, EmailSendResult } from './types.js';
import { assertNoHeaderInjection, assertSafeEmailAddress } from './validation.js';

export interface ResendConfig {
  apiKey: string;
  from: string;
  replyTo?: string;
}

export class ResendEmailProvider implements EmailProvider {
  readonly name = 'resend' as const;

  constructor(private readonly config: ResendConfig) {}

  async send(input: EmailSendInput): Promise<EmailSendResult> {
    const to = assertSafeEmailAddress(input.to);
    const subject = assertNoHeaderInjection(input.subject, 'subject');
    const from = assertNoHeaderInjection(input.from ?? this.config.from, 'from');
    const replyTo = input.replyTo ?? this.config.replyTo;

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.apiKey}`,
      'Content-Type': 'application/json',
    };
    if (input.idempotencyKey) {
      headers['Idempotency-Key'] = assertNoHeaderInjection(input.idempotencyKey, 'idempotencyKey');
    }

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        from,
        to: [to],
        ...(replyTo ? { reply_to: assertNoHeaderInjection(replyTo, 'replyTo') } : {}),
        subject,
        html: input.html,
        text: input.text,
        ...(input.tags?.length
          ? { tags: input.tags.map((name) => ({ name, value: 'true' })) }
          : {}),
      }),
    });

    const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!res.ok || !data.id) {
      throw new Error(`Resend API error (${res.status}): ${data.message ?? 'unknown error'}`);
    }

    return {
      provider: 'resend',
      messageId: data.id,
      mailboxOnly: false,
    };
  }
}
