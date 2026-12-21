import { Pool, type PoolConfig } from 'pg';
import type { Env } from '../config/env.js';
import { logger } from '../lib/logger.js';

let sharedPool: Pool | null = null;

export function buildPoolConfig(config: Env, connectionStringOverride?: string): PoolConfig {
  const connectionString = connectionStringOverride ?? config.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not configured');
  }

  const useSsl =
    config.DB_SSL === 'true' ||
    config.DB_SSL === 'require' ||
    connectionString.includes('sslmode=require');

  return {
    connectionString,
    max: config.DB_POOL_MAX,
    connectionTimeoutMillis: config.DB_CONNECTION_TIMEOUT_MS,
    idleTimeoutMillis: config.DB_IDLE_TIMEOUT_MS,
    ssl: useSsl ? { rejectUnauthorized: true } : undefined,
  };
}

export function createPool(config: Env, connectionStringOverride?: string): Pool {
  const pool = new Pool(buildPoolConfig(config, connectionStringOverride));
  pool.on('error', (err) => {
    logger.error({ err: err.message }, 'Unexpected idle PostgreSQL client error');
  });
  return pool;
}

export function getPool(config: Env): Pool {
  if (!sharedPool) {
    sharedPool = createPool(config);
  }
  return sharedPool;
}

export async function closePool(): Promise<void> {
  if (sharedPool) {
    const poolToClose = sharedPool;
    sharedPool = null;
    await poolToClose.end();
  }
}
