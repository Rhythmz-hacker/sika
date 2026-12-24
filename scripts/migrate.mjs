import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../migrations');

const databaseUrl =
  process.env.NODE_ENV === 'production'
    ? process.env.MIGRATION_DATABASE_URL
    : (process.env.MIGRATION_DATABASE_URL ??
      process.env.DATABASE_URL ??
      'postgresql://sika:sika_dev_password@localhost:5432/sika');

if (!databaseUrl) {
  console.error('FATAL: MIGRATION_DATABASE_URL is required in production');
  process.exit(1);
}

async function main() {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS sika;`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS sika.schema_migrations (
        filename text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    const files = (await fs.readdir(migrationsDir))
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const existing = await client.query(
        'SELECT 1 FROM sika.schema_migrations WHERE filename = $1',
        [file],
      );
      if (existing.rowCount && existing.rowCount > 0) {
        console.log(`skip  ${file}`);
        continue;
      }

      const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
      console.log(`apply ${file}...`);
      await client.query(sql);
      await client.query(
        'INSERT INTO sika.schema_migrations (filename) VALUES ($1)',
        [file],
      );
      console.log(`done  ${file}`);
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
