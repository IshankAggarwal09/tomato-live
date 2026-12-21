import dotenv from 'dotenv';
import { parseEnv } from '../config/env.js';
import { runMigrations } from './migrate.js';
import { createPool } from './pool.js';

dotenv.config({ path: '.env.neon.local', override: true });

async function main(): Promise<void> {
  const command = process.argv[2] as 'up' | 'status' | undefined;
  if (!command || !['up', 'status'].includes(command)) {
    console.error('Usage: tsx src/db/migrateRemote.ts <up|status>');
    process.exit(1);
  }

  const directUrl = process.env.DIRECT_DATABASE_URL?.trim();
  if (!directUrl) {
    console.error('DIRECT_DATABASE_URL must be set in .env.neon.local');
    process.exit(1);
  }

  if (
    directUrl.includes('127.0.0.1') ||
    directUrl.includes('localhost') ||
    directUrl.includes('tomato_live_test')
  ) {
    console.error('Refusing to run remote migration against local or test database');
    process.exit(1);
  }

  const config = parseEnv({
    ...process.env,
    DB_SSL: process.env.DB_SSL ?? 'true',
  });

  const pool = createPool(config, directUrl);
  try {
    const result = await runMigrations(pool, command);
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : 'Remote migration failed');
  process.exit(1);
});
