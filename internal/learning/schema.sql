-- Only typed product events. Source code, prompt text, credentials and account identifiers never enter this queue.
CREATE TABLE IF NOT EXISTS learning_outbox (
    event_id TEXT PRIMARY KEY,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    lease_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    sent_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS learning_outbox_ready ON learning_outbox (available_at, created_at) WHERE sent_at IS NULL;
CREATE TABLE IF NOT EXISTS learning_receipts (
    event_id TEXT PRIMARY KEY,
    received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS learning_daily (
    day_bj DATE NOT NULL,
    kind TEXT NOT NULL,
    problem_id INTEGER NOT NULL,
    scope TEXT NOT NULL,
    outcome TEXT NOT NULL,
    events BIGINT NOT NULL DEFAULT 0,
    total_ms BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (day_bj, kind, problem_id, scope, outcome)
);
-- Malformed records get an auditable coordinate, not a copy of untrusted content.
CREATE TABLE IF NOT EXISTS learning_rejections (
    topic TEXT NOT NULL,
    partition_id INTEGER NOT NULL,
    record_offset BIGINT NOT NULL,
    rejected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY(topic,partition_id,record_offset)
);
