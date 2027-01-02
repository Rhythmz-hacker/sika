export type OtpPurpose =
  | 'login'
  | 'signup'
  | 'reset_password'
  | 'confirm_payout'
  | 'change_phone'
  | 'wallet_pin_reset';

export type OtpChannel = 'sms' | 'voice' | 'email' | 'authenticator';

export interface AuthenticatedUser {
  userId: string;
  sessionId: string;
  platformRole: string;
  platformRoles?: string[];
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}
