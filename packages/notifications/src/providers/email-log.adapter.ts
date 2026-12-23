import { randomUUID } from 'node:crypto';
import type { EmailProvider, EmailSendInput, EmailSendResult } from './types.js';
import { assertNoHeaderInjection, assertSafeEmailAddress } from './validation.js';

export class LogEmailProvider implements EmailProvider {
  readonly name = 'log' as const;

  async send(input: EmailSendInput): Promise<EmailSendResult> {
    const to = assertSafeEmailAddress(input.to);
    const subject = assertNoHeaderInjection(input.subject, 'subject');
    const messageId = `log_email_${randomUUID()}`;
    console.info(
      JSON.stringify({
        event: 'email.log_adapter',
        messageId,
        to,
        subject,
        tags: input.tags ?? [],
        idempotencyKey: input.idempotencyKey ?? null,
      }),
    );
    return {
      provider: 'log',
      messageId,
      mailboxOnly: true,
    };
  }
}
