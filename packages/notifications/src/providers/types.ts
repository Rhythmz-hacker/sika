export interface EmailSendInput {
  to: string;
  subject: string;
  html: string;
  text: string;
  tags?: string[];
  idempotencyKey?: string;
  from?: string;
  replyTo?: string;
}

export interface EmailSendResult {
  provider: 'log' | 'smtp' | 'resend';
  messageId: string;
  mailboxOnly?: boolean;
}

export interface EmailProvider {
  readonly name: 'log' | 'smtp' | 'resend';
  send(input: EmailSendInput): Promise<EmailSendResult>;
}

export interface SmsSendInput {
  to: string;
  text: string;
  idempotencyKey?: string;
}

export interface SmsSendResult {
  provider: 'log';
  messageId: string;
}

export interface SmsProvider {
  readonly name: 'log';
  send(input: SmsSendInput): Promise<SmsSendResult>;
}
