import type { Pool, PoolClient } from 'pg';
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
