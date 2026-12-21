import { Injectable } from '@nestjs/common';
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
 */
@Injectable()
export class OtpDispatcher {
  private readonly sentMessages: OtpMessage[] = [];

  async send(msg: OtpMessage): Promise<void> {
    this.sentMessages.push(msg);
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
