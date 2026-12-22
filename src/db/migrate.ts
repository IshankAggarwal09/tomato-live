import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { logger } from '../lib/logger.js';
import { createPool } from './pool.js';
import { withTransaction } from './transaction.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MIGRATIONS_DIR = path.resolve(__dirname, '../../migrations');

async function ensureMigrationsTable(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
}

async function getMigrationIds(
  migrationsDir: string,
  suffix: '.up.sql' | '.down.sql',
): Promise<string[]> {
  const files = await readdir(migrationsDir);
  return files
    .filter((f) => f.endsWith(suffix))
    .map((f) => f.slice(0, -suffix.length))
    .sort();
}

export async function runMigrations(
  pool: Pool,
  direction: 'up' | 'down' | 'status',
  migrationsDir = DEFAULT_MIGRATIONS_DIR,
): Promise<{ applied: string[]; pending: string[] }> {
  const allUp = await getMigrationIds(migrationsDir, '.up.sql');

  if (direction === 'status') {
    const { rows: regRows } = await pool.query<{ reg: string | null }>(
      "SELECT to_regclass('public.schema_migrations') AS reg",
    );
    if (!regRows[0]?.reg) {
      return { applied: [], pending: allUp };
    }
    const { rows } = await pool.query<{ id: string }>(
      'SELECT id FROM schema_migrations ORDER BY id ASC',
    );
    const appliedSet = new Set(rows.map((r) => r.id));
    return {
      applied: Array.from(appliedSet),
      pending: allUp.filter((id) => !appliedSet.has(id)),
    };
  }

  await ensureMigrationsTable(pool);

  const { rows } = await pool.query<{ id: string }>(
    'SELECT id FROM schema_migrations ORDER BY id ASC',
  );
  const appliedSet = new Set(rows.map((r) => r.id));
  const pending = allUp.filter((id) => !appliedSet.has(id));

  if (direction === 'up') {
    for (const id of pending) {
      const sql = await readFile(path.join(migrationsDir, `${id}.up.sql`), 'utf8');
      await withTransaction(pool, async (client) => {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [id]);
      });
      logger.info({ migration: id }, 'Applied migration');
    }
    return { applied: [...appliedSet, ...pending], pending: [] };
  }

  const lastApplied = rows.at(-1)?.id;
  if (!lastApplied) {
    return { applied: [], pending };
  }

  const downSql = await readFile(path.join(migrationsDir, `${lastApplied}.down.sql`), 'utf8');
  await withTransaction(pool, async (client) => {
    await client.query(downSql);
    await client.query('DELETE FROM schema_migrations WHERE id = $1', [lastApplied]);
  });
  logger.info({ migration: lastApplied }, 'Rolled back migration');

  return {
    applied: rows.slice(0, -1).map((r) => r.id),
    pending: [lastApplied, ...pending],
  };
}

async function main(): Promise<void> {
  const { config } = await import('dotenv');
  config();
  const { parseEnv } = await import('../config/env.js');
  const env = parseEnv(process.env);
  const command = process.argv[2] as 'up' | 'down' | 'status' | undefined;
  if (!command || !['up', 'down', 'status'].includes(command)) {
    console.error('Usage: tsx src/db/migrate.ts <up|down|status>');
    process.exit(1);
  }

  const connectionString = env.DIRECT_DATABASE_URL ?? env.DATABASE_URL;
  if (!connectionString) {
    console.error('DIRECT_DATABASE_URL or DATABASE_URL must be set');
    process.exit(1);
  }

  const pool = createPool(env, connectionString);
  try {
    const result = await runMigrations(pool, command);
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
