import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env.js';
import { createPool } from '../db/pool.js';
import { signAccessToken } from '../modules/auth/jwt.js';

async function main(): Promise<void> {
  const emailArg = process.argv[2] ?? `admin-${randomUUID().slice(0, 8)}@tomato.local`;
  const pool = createPool(env);
  try {
    const actorId = randomUUID();
    await pool.query(
      `INSERT INTO actors (id, role, email, password_hash)
       VALUES ($1, 'ADMIN', $2, '!ADMIN_CLI_ONLY!')
       ON CONFLICT (email) DO NOTHING`,
      [actorId, emailArg],
    );

    const { rows } = await pool.query<{ id: string }>(
      `SELECT id FROM actors WHERE email = $1 AND role = 'ADMIN'`,
      [emailArg],
    );
    const resolvedId = rows[0]?.id;
    if (!resolvedId) {
      throw new Error('Failed to create or resolve ADMIN actor');
    }

    const token = await signAccessToken(env, {
      actorId: resolvedId,
      role: 'ADMIN',
      expiresIn: '15m',
    });

    console.log(JSON.stringify({ actor_id: resolvedId, role: 'ADMIN', token }, null, 2));
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
