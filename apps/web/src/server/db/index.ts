import pg, { type PoolClient } from 'pg';
import { log } from '../logging.ts';

export const types = new pg.TypeOverrides();
types.setTypeParser(pg.types.builtins.INT8, value => {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new RangeError('Unsafe PostgreSQL bigint');
  return number;
});

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3000, types });
pool.on('error', error => log({ event: 'db.pool_error', error }));

export async function transaction<T>(
  run: (client: PoolClient) => Promise<T>,
  source: pg.Pool = pool,
): Promise<T> {
  const client = await source.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
