import type { Pool } from 'pg';

export async function checkDatabaseHealth(pool: Pool, timeoutMs = 2000): Promise<{ ok: boolean }> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Database health check timed out')), timeoutMs);
    });

    await Promise.race([pool.query('SELECT 1'), timeoutPromise]);
    return { ok: true };
  } catch {
    return { ok: false };
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}
