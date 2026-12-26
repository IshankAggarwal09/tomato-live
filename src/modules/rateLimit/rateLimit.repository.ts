import type { Pool } from 'pg';
import type { RateLimitDecision, RateLimitPolicy } from './rateLimit.types.js';

interface RateLimitRow {
  request_count: number;
  reset_epoch: number;
  retry_after_seconds: number;
}

/**
 * Atomically consumes one quota unit for (actor_id, policy) using PostgreSQL
 * statement_timestamp() so all application instances share consistent window state.
 */
export async function consumeRateLimitToken(
  pool: Pool,
  actorId: string,
  policy: RateLimitPolicy,
): Promise<RateLimitDecision> {
  const { rows } = await pool.query<RateLimitRow>(
    `INSERT INTO rate_limit_buckets (actor_id, policy, window_started_at, request_count, updated_at)
     VALUES ($1, $2, statement_timestamp(), 1, statement_timestamp())
     ON CONFLICT (actor_id, policy) DO UPDATE
     SET
       window_started_at = CASE
         WHEN rate_limit_buckets.window_started_at + ($3::int * interval '1 second') <= statement_timestamp()
         THEN statement_timestamp()
         ELSE rate_limit_buckets.window_started_at
       END,
       request_count = CASE
         WHEN rate_limit_buckets.window_started_at + ($3::int * interval '1 second') <= statement_timestamp()
         THEN 1
         ELSE LEAST(rate_limit_buckets.request_count + 1, $4::int + 1)
       END,
       updated_at = statement_timestamp()
     RETURNING
       request_count,
       FLOOR(EXTRACT(EPOCH FROM (window_started_at + ($3::int * interval '1 second'))))::int AS reset_epoch,
       GREATEST(1, CEIL(EXTRACT(EPOCH FROM (window_started_at + ($3::int * interval '1 second') - statement_timestamp()))))::int AS retry_after_seconds`,
    [actorId, policy.name, policy.windowSeconds, policy.maxRequests],
  );

  const row = rows[0]!;
  const allowed = row.request_count <= policy.maxRequests;
  const remaining = Math.max(0, policy.maxRequests - row.request_count);

  return {
    allowed,
    limit: policy.maxRequests,
    remaining,
    resetEpochSeconds: row.reset_epoch,
    retryAfterSeconds: allowed ? 0 : row.retry_after_seconds,
  };
}
