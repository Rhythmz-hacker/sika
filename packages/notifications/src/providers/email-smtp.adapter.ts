import nodemailer from 'nodemailer';
import type { EmailProvider, EmailSendInput, EmailSendResult } from './types.js';
import { assertNoHeaderInjection, assertSafeEmailAddress } from './validation.js';

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  replyTo?: string;
}

export class SmtpEmailProvider implements EmailProvider {
  readonly name = 'smtp' as const;
  private readonly transporter: nodemailer.Transporter;

  constructor(private readonly config: SmtpConfig) {
    this.transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.port === 465,
      requireTLS: true,
      tls: {
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
      },
      auth: {
        user: config.user,
        pass: config.pass,
      },
    });
  }

  async send(input: EmailSendInput): Promise<EmailSendResult> {
    const to = assertSafeEmailAddress(input.to);
    const subject = assertNoHeaderInjection(input.subject, 'subject');
    const from = assertNoHeaderInjection(input.from ?? this.config.from, 'from');
    const replyTo = input.replyTo ?? this.config.replyTo;

    const info = await this.transporter.sendMail({
      from,
      to,
      replyTo: replyTo ? assertNoHeaderInjection(replyTo, 'replyTo') : undefined,
      subject,
      html: input.html,
      text: input.text,
      headers: input.idempotencyKey
        ? { 'X-Idempotency-Key': assertNoHeaderInjection(input.idempotencyKey, 'idempotencyKey') }
        : undefined,
    });

    return {
      provider: 'smtp',
      messageId: info.messageId || `smtp_${Date.now()}`,
      mailboxOnly: false,
    };
  }
}
