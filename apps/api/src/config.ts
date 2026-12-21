export interface AppConfig {
  port: number;
  nodeEnv: string;
  databaseUrl: string;
  redisUrl: string;
  jwtAccessSecret: string;
  jwtRefreshSecret: string;
  hashPepper: string;
  encryptionKeyHex: string;
  consumerWalletLiveEnabled: boolean;
}

export function loadConfig(): AppConfig {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const databaseUrl =
    process.env.DATABASE_URL ??
    'postgresql://sika_app:sika_app_dev_password@localhost:5432/sika';
  const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
  const jwtAccessSecret =
    process.env.JWT_ACCESS_SECRET ??
    (nodeEnv === 'production' ? '' : 'sika-dev-jwt-access-secret-change-in-production');
  const jwtRefreshSecret =
    process.env.JWT_REFRESH_SECRET ??
    (nodeEnv === 'production' ? '' : 'sika-dev-jwt-refresh-secret-change-in-production');
  const hashPepper =
    process.env.HASH_PEPPER ?? (nodeEnv === 'production' ? '' : 'sika-dev-pepper-change-in-production');
  const encryptionKeyHex =
    process.env.ENCRYPTION_KEY_HEX ??
    (nodeEnv === 'production'
      ? ''
      : '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef');

  if (nodeEnv === 'production') {
    if (!jwtAccessSecret || !jwtRefreshSecret || !hashPepper || !encryptionKeyHex) {
      throw new Error('Missing required security secrets in production environment');
    }
  }

  return {
    port: Number(process.env.PORT ?? 4000),
    nodeEnv,
    databaseUrl,
    redisUrl,
    jwtAccessSecret,
    jwtRefreshSecret,
    hashPepper,
    encryptionKeyHex,
    consumerWalletLiveEnabled: process.env.CONSUMER_WALLET_LIVE_ENABLED === 'true',
  };
}
