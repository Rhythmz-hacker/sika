import pg from 'pg';

// Parse PostgreSQL int8 (BIGINT, OID 20) as JavaScript string or handle via BigInt in mappers.
// Keeping pg's default string for int8 avoids silent precision loss > Number.MAX_SAFE_INTEGER.

export function createPool(connectionString: string): pg.Pool {
  const pool = new pg.Pool({ connectionString });
  pool.on('connect', (client) => {
    client.query('SET search_path TO sika, public').catch(() => {
      // Handled by query callers if connection closes immediately
    });
  });
  return pool;
}

export async function withTransaction<T>(
  pool: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('SET search_path TO sika, public');
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
