import Redis from 'ioredis';
import pg from 'pg';

function normalizeGhanaPhone(raw) {
  const digits = raw.replace(/[\s\-()]/g, '');
  if (/^\+233[235][0-9]{8}$/.test(digits)) return digits;
  if (/^233[235][0-9]{8}$/.test(digits)) return `+${digits}`;
  if (/^0[235][0-9]{8}$/.test(digits)) return `+233${digits.slice(1)}`;
  throw new Error(`Invalid Ghana phone number: ${raw}`);
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--') && i + 1 < argv.length) {
      out[arg.slice(2)] = argv[++i];
    }
  }
  return out;
}

async function main() {
  if (process.env.STAGING_OTP_VIEWER_ENABLED !== 'true') {
    throw new Error('Disabled: STAGING_OTP_VIEWER_ENABLED must be "true"');
  }
  if (process.env.SMS_PROVIDER_API_KEY) {
    throw new Error('Disabled: real SMS provider is configured');
  }

  const args = parseArgs(process.argv.slice(2));
  if (!args.phone) {
    throw new Error('Usage: node scripts/show-staging-otp.mjs --phone "+233..."');
  }
  const phone = normalizeGhanaPhone(args.phone);

  const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
  const dbUrl = process.env.DATABASE_URL ?? process.env.MIGRATION_DATABASE_URL;
  if (!dbUrl) {
    throw new Error('DATABASE_URL is required for audit logging');
  }

  const redis = new Redis(redisUrl);
  const pool = new pg.Pool({ connectionString: dbUrl });

  try {
    const raw = await redis.get(`staging_otp:${phone}`);
    if (!raw) {
      throw new Error(`No active unexpired OTP found for ${phone}`);
    }
    const parsed = JSON.parse(raw);
    if (!parsed.expiresAt || Number(parsed.expiresAt) <= Date.now()) {
      throw new Error(`OTP for ${phone} has expired`);
    }

    await pool.query(
      `INSERT INTO sika.audit_logs (actor_type, action, entity_type, after)
       VALUES ('system', 'staging_otp.cli_viewed', 'otp_challenge', $1::jsonb)`,
      [JSON.stringify({ phoneMasked: `${phone.slice(0, 4)}****${phone.slice(-3)}`, purpose: parsed.purpose })],
    );

    console.log(
      JSON.stringify({
        phone,
        code: parsed.code,
        purpose: parsed.purpose,
        expiresAt: new Date(Number(parsed.expiresAt)).toISOString(),
      }),
    );
  } finally {
    await redis.quit();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('ERROR:', err.message);
  process.exit(1);
});
