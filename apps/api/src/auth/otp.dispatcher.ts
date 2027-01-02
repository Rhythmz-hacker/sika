import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import type { OtpChannel, OtpPurpose } from './auth.types.js';

export interface OtpMessage {
  destination: string;
  channel: OtpChannel;
  purpose: OtpPurpose;
  code: string;
}

/**
 * Dispatches OTPs. In production, this enqueues an SMS/email notification;
 * in dev/test it records the last dispatched message in memory for test verification.
 * When STAGING_OTP_VIEWER_ENABLED=true and no SMS provider is configured,
 * stores the staging code in Redis (TTL 5m, never logged) for Sika Control / CLI inspection.
 */
@Injectable()
export class OtpDispatcher {
  private readonly sentMessages: OtpMessage[] = [];

  constructor(@Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis) {}

  async send(msg: OtpMessage): Promise<void> {
    this.sentMessages.push(msg);
    if (
      this.redis &&
      process.env.STAGING_OTP_VIEWER_ENABLED === 'true' &&
      !process.env.SMS_PROVIDER_API_KEY
    ) {
      await this.redis.set(
        `staging_otp:${msg.destination}`,
        JSON.stringify({
          code: msg.code,
          purpose: msg.purpose,
          expiresAt: Date.now() + 300_000,
        }),
        'EX',
        300,
      );
    }
  }

  getLastCode(destination: string, purpose?: OtpPurpose): string | undefined {
    for (let i = this.sentMessages.length - 1; i >= 0; i--) {
      const m = this.sentMessages[i]!;
      if (m.destination === destination && (!purpose || m.purpose === purpose)) {
        return m.code;
      }
    }
    return undefined;
  }

  clear(): void {
    this.sentMessages.length = 0;
  }
}
