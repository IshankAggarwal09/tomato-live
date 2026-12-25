import type { DatabaseError, Pool, PoolClient } from 'pg';
import { logger } from '../lib/logger.js';

export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let discardClient = false;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      discardClient = true;
      logger.error(
        { err: rollbackErr instanceof Error ? rollbackErr.message : 'Unknown rollback error' },
        'Failed to rollback transaction',
      );
    }
    throw err;
  } finally {
    client.release(discardClient);
  }
}

export async function withDeadlockRetry<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
  maxAttempts = 3,
): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await withTransaction(pool, fn);
    } catch (err) {
      const code = (err as DatabaseError)?.code;
      if ((code === '40P01' || code === '40001') && attempt < maxAttempts) {
        continue;
      }
      throw err;
    }
  }
  throw new Error('Exhausted deadlock retries');
}
