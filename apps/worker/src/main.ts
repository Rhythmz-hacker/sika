import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { createPool } from '@sika/ledger';
import pg from 'pg';
import {
  DAILY_KYC_EXPIRY_SCHEDULE,
  DAILY_POOL_CHECK_SCHEDULE,
  DAILY_SUSU_DUE_SCHEDULE,
  WorkerService,
} from './worker.service.js';

const QUEUE_NAME = 'sika-jobs';
const WORKER_HEARTBEAT_KEY = 'sika:worker:heartbeat';
const WORKER_HEARTBEAT_INTERVAL_MS = 30_000;
const WORKER_HEARTBEAT_TTL_SECONDS = 90;

async function bootstrap() {
  const databaseUrl =
    process.env.DATABASE_URL ??
    'postgresql://sika_app:sika_app_dev_password@localhost:5432/sika';
  const migrationDatabaseUrl = process.env.MIGRATION_DATABASE_URL;
  const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
  const encryptionKeyHex =
    process.env.ENCRYPTION_KEY_HEX ??
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  const appPool = createPool(databaseUrl);
  const migrationPool = migrationDatabaseUrl ? new pg.Pool({ connectionString: migrationDatabaseUrl }) : null;
  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });

  const service = new WorkerService(appPool, migrationPool, encryptionKeyHex);
  const queue = new Queue(QUEUE_NAME, { connection: connection as never });

  const writeHeartbeat = async () => {
    try {
      await connection.set(
        WORKER_HEARTBEAT_KEY,
        String(Date.now()),
        'EX',
        WORKER_HEARTBEAT_TTL_SECONDS,
      );
    } catch (err) {
      console.error('Worker heartbeat failed:', err);
    }
  };
  await writeHeartbeat();
  const heartbeatTimer = setInterval(() => {
    void writeHeartbeat();
  }, WORKER_HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref();

  await queue.upsertJobScheduler('sweep-callbacks', { every: 60_000 }, { name: 'sweep-callbacks' });
  await queue.upsertJobScheduler('expire-payments', { every: 60_000 }, { name: 'expire-payments' });
  await queue.upsertJobScheduler('deliver-webhooks', { every: 15_000 }, { name: 'deliver-webhooks' });
  await queue.upsertJobScheduler(
    'deliver-notifications',
    { every: 10_000 },
    { name: 'deliver-notifications' },
  );
  await queue.upsertJobScheduler('cleanup-expired', { every: 3_600_000 }, { name: 'cleanup-expired' });
  await queue.upsertJobScheduler(
    'release-settlement-holds',
    { every: 300_000 },
    { name: 'release-settlement-holds' },
  );
  await queue.upsertJobScheduler(
    'daily-pool-check',
    DAILY_POOL_CHECK_SCHEDULE,
    { name: 'daily-pool-check' },
  );
  await queue.upsertJobScheduler(
    'susu-due-cycles',
    DAILY_SUSU_DUE_SCHEDULE,
    { name: 'susu-due-cycles' },
  );
  await queue.upsertJobScheduler(
    'kyc-expiry-reminders',
    DAILY_KYC_EXPIRY_SCHEDULE,
    { name: 'kyc-expiry-reminders' },
  );
  await queue.upsertJobScheduler(
    'merchant-health-hourly',
    { every: 3_600_000 },
    { name: 'merchant-health-hourly' },
  );
  await queue.upsertJobScheduler(
    'regulatory-deadlines-daily',
    { pattern: '0 8 * * *', tz: 'Africa/Accra' },
    { name: 'regulatory-deadlines-daily' },
  );
  await queue.upsertJobScheduler(
    'status-snapshots-hourly',
    { every: 3_600_000 },
    { name: 'status-snapshots-hourly' },
  );
  if (migrationPool) {
    await queue.upsertJobScheduler(
      'monthly-partitions',
      { pattern: '0 2 1 * *' },
      { name: 'monthly-partitions' },
    );
  }

  const worker = new Worker(
    QUEUE_NAME,
    async (job) => {
      switch (job.name) {
        case 'sweep-callbacks':
          return service.sweepStuckCallbacks();
        case 'expire-payments':
          return service.expireTimedOutPayments();
        case 'deliver-webhooks':
          return service.deliverDueWebhooks();
        case 'deliver-notifications':
          return service.deliverQueuedNotifications();
        case 'cleanup-expired':
          return service.cleanupExpiredRecords();
        case 'release-settlement-holds':
          return service.releaseExpiredSettlementHolds();
        case 'daily-pool-check':
          return service.runDailyPoolCheck();
        case 'susu-due-cycles':
          return service.processSusuDueCycles();
        case 'kyc-expiry-reminders':
          return service.checkExpiringKycDocuments();
        case 'merchant-health-hourly':
          return service.recalculateMerchantHealthScores();
        case 'regulatory-deadlines-daily':
          return service.checkRegulatoryDeadlines();
        case 'status-snapshots-hourly':
          return service.recordDailyStatusSnapshots();
        case 'monthly-partitions':
          return service.ensureMonthlyPartitions();
        default:
          return null;
      }
    },
    { connection: connection as never },
  );

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('Worker received shutdown signal; finishing active job (max 20s)...');
    const forceTimer = setTimeout(() => {
      console.error('Worker graceful shutdown timed out after 20s; forcing exit.');
      process.exit(1);
    }, 20_000);
    forceTimer.unref();

    clearInterval(heartbeatTimer);
    await worker.close();
    await queue.close();
    await connection.quit();
    await appPool.end();
    if (migrationPool) await migrationPool.end();
    clearTimeout(forceTimer);
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  console.log('Sika Worker started');
}

bootstrap().catch((err) => {
  console.error('Worker failed:', err);
  process.exit(1);
});
