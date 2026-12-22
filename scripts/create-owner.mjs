import { randomBytes } from 'node:crypto';
import pg from 'pg';

function normalizeGhanaPhone(raw) {
  const digits = raw.replace(/[\s\-()]/g, '');
  if (/^\+233[235][0-9]{8}$/.test(digits)) return digits;
  if (/^233[235][0-9]{8}$/.test(digits)) return `+${digits}`;
  if (/^0[235][0-9]{8}$/.test(digits)) return `+233${digits.slice(1)}`;
  throw new Error(`Invalid Ghana phone number: ${raw}`);
}

export async function createControlOwner(
  pool,
  input,
) {
  const name = input.name?.trim();
  const email = input.email?.trim().toLowerCase();
  const phone = normalizeGhanaPhone(input.phone ?? '');
  if (!name || !email) {
    throw new Error('name, phone, and email are required');
  }

  const existingSuper = await pool.query(
    `SELECT id, email FROM sika.users WHERE platform_role = 'super_admin' LIMIT 1`,
  );
  if ((existingSuper.rowCount ?? 0) > 0) {
    if (!input.force) {
      throw new Error(
        `A super_admin already exists (${existingSuper.rows[0].email}). Pass --force with --note "..." to override.`,
      );
    }
    if (!input.note?.trim()) {
      throw new Error('--note is required when using --force');
    }
  }

  const tempPassword = input.password ?? randomBytes(18).toString('base64url');
  let passwordHash = input.passwordHash;
  if (!passwordHash) {
    const argon2Mod = await import('argon2').catch(
      () => import('../apps/api/node_modules/argon2/argon2.cjs'),
    );
    const argon2 = argon2Mod.default ?? argon2Mod;
    passwordHash = await argon2.hash(tempPassword, { type: argon2.argon2id });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existingUser = await client.query(
      `SELECT id FROM sika.users WHERE email = $1 OR phone_e164 = $2 LIMIT 1`,
      [email, phone],
    );

    let userId;
    if ((existingUser.rowCount ?? 0) > 0) {
      userId = existingUser.rows[0].id;
      await client.query(
        `UPDATE sika.users
         SET full_name = $1, email = $2, phone_e164 = $3, platform_role = 'super_admin', password_hash = COALESCE(password_hash, $4)
         WHERE id = $5`,
        [name, email, phone, passwordHash, userId],
      );
    } else {
      const ins = await client.query(
        `INSERT INTO sika.users (full_name, email, phone_e164, password_hash, platform_role, phone_verified_at, email_verified_at)
         VALUES ($1, $2, $3, $4, 'super_admin', now(), now())
         RETURNING id`,
        [name, email, phone, passwordHash],
      );
      userId = ins.rows[0].id;
    }

    await client.query(
      `INSERT INTO sika.audit_logs (actor_type, actor_id, action, entity_type, entity_id, after)
       VALUES ('system', $1, 'control.owner_created', 'user', $1, $2::jsonb)`,
      [
        userId,
        JSON.stringify({
          email,
          phone,
          forced: Boolean(input.force),
          note: input.note ?? null,
        }),
      ],
    );

    await client.query('COMMIT');
    return { userId, email, phone, tempPassword: input.password ? undefined : tempPassword };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--force') {
      out.force = true;
    } else if (arg.startsWith('--') && i + 1 < argv.length) {
      const key = arg.slice(2);
      out[key] = argv[++i];
    }
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = parseArgs(process.argv.slice(2));
  const databaseUrl =
    process.env.MIGRATION_DATABASE_URL ??
    process.env.DATABASE_URL ??
    'postgresql://sika:sika_dev_password@localhost:5432/sika';
  const pool = new pg.Pool({ connectionString: databaseUrl });
  createControlOwner(pool, args)
    .then((res) => {
      console.log('Sika Control owner created:', {
        userId: res.userId,
        email: res.email,
        phone: res.phone,
        tempPassword: res.tempPassword,
      });
      return pool.end();
    })
    .catch((err) => {
      console.error('ERROR:', err.message);
      pool.end().finally(() => process.exit(1));
    });
}
