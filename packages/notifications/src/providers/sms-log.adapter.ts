import { randomUUID } from 'node:crypto';
import type { SmsProvider, SmsSendInput, SmsSendResult } from './types.js';

/**
 * Log-only SMS provider. Kept behind the SmsProvider interface so a real Ghana
 * SMS gateway adapter can be plugged in later without changing callers.
 */
export class LogSmsProvider implements SmsProvider {
  readonly name = 'log' as const;

  async send(input: SmsSendInput): Promise<SmsSendResult> {
    const messageId = `log_sms_${randomUUID()}`;
    console.info(
      JSON.stringify({
        event: 'sms.log_adapter',
        messageId,
        toLast4: input.to.slice(-4),
        idempotencyKey: input.idempotencyKey ?? null,
      }),
    );
    return {
      provider: 'log',
      messageId,
    };
  }
}
