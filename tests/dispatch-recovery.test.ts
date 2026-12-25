import { describe, it, expect, vi } from 'vitest';
import type { Pool } from 'pg';
import { recoverOverdueDispatchJobs } from '../src/modules/dispatch/dispatch.service.js';
import { POST as dispatchRecoveryPost } from '../api/dispatch-recovery.js';

function createMockPool(rows: Array<{ id: string; generation: number }>): Pool {
  return {
    query: vi.fn().mockResolvedValue({ rows }),
  } as unknown as Pool;
}

describe('dispatch recovery', () => {
  it('recovers overdue PENDING jobs with a bounded recovery-specific idempotency key', async () => {
    const pool = createMockPool([
      { id: 'job-1', generation: 1 },
      { id: 'job-2', generation: 3 },
    ]);
    const publish = vi.fn().mockResolvedValue(undefined);

    const recovered = await recoverOverdueDispatchJobs(pool, { publish }, 20);

    expect(recovered).toBe(2);
    expect(publish).toHaveBeenCalledTimes(2);
    const firstKey = publish.mock.calls[0]?.[1]?.idempotencyKey;
    const secondKey = publish.mock.calls[1]?.[1]?.idempotencyKey;
    expect(firstKey).toMatch(/^job-1:g1:rec:\d+$/);
    expect(secondKey).toMatch(/^job-2:g3:rec:\d+$/);
  });

  it('returns 0 when no overdue PENDING jobs exist (future/completed jobs excluded by SQL)', async () => {
    const pool = createMockPool([]);
    const publish = vi.fn().mockResolvedValue(undefined);

    const recovered = await recoverOverdueDispatchJobs(pool, { publish }, 20);

    expect(recovered).toBe(0);
    expect(publish).not.toHaveBeenCalled();
    const sql = (pool.query as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as string;
    expect(sql).toContain("status = 'PENDING'");
    expect(sql).toContain("run_at <= statement_timestamp() - interval '5 seconds'");
  });

  it('does not starve later jobs when an earlier recovery publish fails', async () => {
    const pool = createMockPool([
      { id: 'job-fail', generation: 1 },
      { id: 'job-ok', generation: 2 },
    ]);
    const publish = vi
      .fn()
      .mockRejectedValueOnce(new Error('queue transient error'))
      .mockResolvedValueOnce(undefined);

    const recovered = await recoverOverdueDispatchJobs(pool, { publish }, 20);

    expect(recovered).toBe(1);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('uses identical recovery idempotency key within the same 15-minute window for duplicate recovery safety', async () => {
    const pool = createMockPool([{ id: 'job-dup', generation: 1 }]);
    const publish = vi.fn().mockResolvedValue(undefined);

    await recoverOverdueDispatchJobs(pool, { publish }, 20);
    await recoverOverdueDispatchJobs(pool, { publish }, 20);

    const key1 = publish.mock.calls[0]?.[1]?.idempotencyKey;
    const key2 = publish.mock.calls[1]?.[1]?.idempotencyKey;
    expect(key1).toBe(key2);
  });

  it('rejects unauthenticated public HTTP requests to api/dispatch-recovery', async () => {
    const req = new Request('https://tomato-live-ishank.vercel.app/api/dispatch-recovery', {
      method: 'POST',
    });
    const res = await dispatchRecoveryPost(req);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });
});
