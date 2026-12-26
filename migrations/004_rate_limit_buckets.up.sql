CREATE TABLE rate_limit_buckets (
  actor_id UUID NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
  policy TEXT NOT NULL,
  window_started_at TIMESTAMPTZ NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (actor_id, policy)
);

CREATE INDEX idx_rate_limit_buckets_window ON rate_limit_buckets (window_started_at);
