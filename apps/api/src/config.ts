export interface AppConfig {
  port: number;
  nodeEnv: string;
  databaseUrl: string;
  redisUrl: string;
  jwtAccessSecret: string;
  jwtRefreshSecret: string;
  hashPepper: string;
  phoneHashKey: string;
  encryptionKeyHex: string;
  consumerWalletLiveEnabled: boolean;
  otpConsoleStub: boolean;
  minioEndpoint: string;
  minioAccessKey: string;
  minioSecretKey: string;
  minioBucket: string;
  sandboxCallbackSecret: string;
  paystackSecretKey: string;
  financialRecordRetentionYears: number;
  appBaseUrl: string;
  corsAllowedOrigins: string[];
  cookieDomain?: string;
  providerCallbackBaseUrl: string;
}

function parseOrigins(raw: string | undefined, fallback: string[]): string[] {
  if (!raw || !raw.trim()) return fallback;
  return raw
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

const DEV_DEFAULTS = new Set([
  'sika-dev-jwt-access-secret-change-in-production',
  'sika-dev-jwt-refresh-secret-change-in-production',
  'sika-dev-pepper-change-in-production',
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  'sika_minio_dev_password',
  'sika_minio',
  'sika_dev_password',
  'sika_app_dev_password',
]);

function assertProdSecret(name: string, value: string | undefined, minLength = 32): string {
  if (!value || !value.trim()) {
    throw new Error(`FATAL: Missing required production secret ${name}`);
  }
  const trimmed = value.trim();
  if (DEV_DEFAULTS.has(trimmed) || trimmed.toLowerCase().includes('change-in-production')) {
    throw new Error(`FATAL: ${name} is still set to a development default in production`);
  }
  if (trimmed.length < minLength) {
    throw new Error(`FATAL: ${name} must be at least ${minLength} characters in production`);
  }
  return trimmed;
}

export function loadConfig(): AppConfig {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const isProd = nodeEnv === 'production';
  const otpConsoleStub = process.env.OTP_CONSOLE_STUB === 'true';

  if (isProd) {
    if (otpConsoleStub) {
      throw new Error('FATAL: OTP_CONSOLE_STUB=true is forbidden in production');
    }
    const databaseUrl = assertProdSecret('DATABASE_URL', process.env.DATABASE_URL, 20);
    if (databaseUrl.includes('sika_app_dev_password') || databaseUrl.includes('sika_dev_password')) {
      throw new Error('FATAL: DATABASE_URL uses a development default password in production');
    }
    const redisUrl = assertProdSecret('REDIS_URL', process.env.REDIS_URL, 10);
    const jwtAccessSecret = assertProdSecret('JWT_ACCESS_SECRET', process.env.JWT_ACCESS_SECRET, 32);
    const jwtRefreshSecret = assertProdSecret('JWT_REFRESH_SECRET', process.env.JWT_REFRESH_SECRET, 32);
    const hashPepper = assertProdSecret('HASH_PEPPER', process.env.HASH_PEPPER, 32);
    const encryptionKeyHex = assertProdSecret('ENCRYPTION_KEY_HEX', process.env.ENCRYPTION_KEY_HEX, 64);
    if (!/^[0-9a-fA-F]{64}$/.test(encryptionKeyHex)) {
      throw new Error('FATAL: ENCRYPTION_KEY_HEX must be 64 hex characters (32 bytes)');
    }
    const minioAccessKey = assertProdSecret('MINIO_ACCESS_KEY', process.env.MINIO_ACCESS_KEY, 8);
    const minioSecretKey = assertProdSecret('MINIO_SECRET_KEY', process.env.MINIO_SECRET_KEY, 16);

    return {
      port: Number(process.env.PORT ?? 4000),
      nodeEnv,
      databaseUrl,
      redisUrl,
      jwtAccessSecret,
      jwtRefreshSecret,
      hashPepper,
      phoneHashKey: process.env.PHONE_HASH_KEY?.trim() || hashPepper,
      encryptionKeyHex,
      consumerWalletLiveEnabled: process.env.CONSUMER_WALLET_LIVE_ENABLED === 'true',
      otpConsoleStub: false,
      minioEndpoint: assertProdSecret('MINIO_ENDPOINT', process.env.MINIO_ENDPOINT, 8),
      minioAccessKey,
      minioSecretKey,
      minioBucket: process.env.MINIO_BUCKET ?? 'sika-kyc',
      sandboxCallbackSecret: process.env.SANDBOX_CALLBACK_SECRET ?? '',
      paystackSecretKey: process.env.PAYSTACK_SECRET_KEY ?? '',
      financialRecordRetentionYears: Number(process.env.FINANCIAL_RECORD_RETENTION_YEARS ?? 7),
      appBaseUrl: (process.env.APP_BASE_URL ?? 'http://localhost:3000').trim().replace(/\/+$/, ''),
      corsAllowedOrigins: parseOrigins(process.env.CORS_ALLOWED_ORIGINS, []),
      cookieDomain: process.env.COOKIE_DOMAIN?.trim() || undefined,
      providerCallbackBaseUrl: (
        process.env.PROVIDER_CALLBACK_BASE_URL ??
        process.env.API_BASE_URL ??
        'http://localhost:4000'
      )
        .trim()
        .replace(/\/+$/, ''),
    };
  }

  return {
    port: Number(process.env.PORT ?? 4000),
    nodeEnv,
    databaseUrl:
      process.env.DATABASE_URL ??
      'postgresql://sika_app:sika_app_dev_password@localhost:5432/sika',
    redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
    jwtAccessSecret:
      process.env.JWT_ACCESS_SECRET ?? 'sika-dev-jwt-access-secret-change-in-production',
    jwtRefreshSecret:
      process.env.JWT_REFRESH_SECRET ?? 'sika-dev-jwt-refresh-secret-change-in-production',
    hashPepper: process.env.HASH_PEPPER ?? 'sika-dev-pepper-change-in-production',
    phoneHashKey: process.env.PHONE_HASH_KEY ?? 'sika-dev-phone-hash-key-change-in-production',
    encryptionKeyHex:
      process.env.ENCRYPTION_KEY_HEX ??
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    consumerWalletLiveEnabled: process.env.CONSUMER_WALLET_LIVE_ENABLED === 'true',
    otpConsoleStub,
    minioEndpoint: process.env.MINIO_ENDPOINT ?? 'http://localhost:9000',
    minioAccessKey: process.env.MINIO_ACCESS_KEY ?? 'sika_minio',
    minioSecretKey: process.env.MINIO_SECRET_KEY ?? 'sika_minio_dev_password',
    minioBucket: process.env.MINIO_BUCKET ?? 'sika-kyc',
    sandboxCallbackSecret:
      process.env.SANDBOX_CALLBACK_SECRET ?? 'sika-dev-sandbox-callback-secret',
    paystackSecretKey: process.env.PAYSTACK_SECRET_KEY ?? '',
    financialRecordRetentionYears: Number(process.env.FINANCIAL_RECORD_RETENTION_YEARS ?? 7),
    appBaseUrl: (process.env.APP_BASE_URL ?? 'http://localhost:3000').trim().replace(/\/+$/, ''),
    corsAllowedOrigins: parseOrigins(process.env.CORS_ALLOWED_ORIGINS, [
      'http://localhost:3000',
      'http://127.0.0.1:3000',
    ]),
    cookieDomain: process.env.COOKIE_DOMAIN?.trim() || undefined,
    providerCallbackBaseUrl: (
      process.env.PROVIDER_CALLBACK_BASE_URL ??
      process.env.API_BASE_URL ??
      'http://localhost:4000'
    )
      .trim()
      .replace(/\/+$/, ''),
  };
}
