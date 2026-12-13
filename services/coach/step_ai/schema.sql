-- Apply with the migration role, separately from the web and worker processes.
CREATE EXTENSION IF NOT EXISTS vector;
CREATE SCHEMA IF NOT EXISTS step_ai;

CREATE TABLE IF NOT EXISTS step_ai.catalog (
    version text NOT NULL,
    locale text NOT NULL CHECK (locale IN ('en','zh')),
    path text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('problem','topic')),
    label text NOT NULL,
    summary text NOT NULL,
    linked integer[] NOT NULL,
    lexemes tsvector NOT NULL,
    embedding vector(384) NOT NULL,
    imported_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (version,locale,path)
);
CREATE INDEX IF NOT EXISTS step_catalog_lexemes ON step_ai.catalog USING gin (lexemes);
-- Exact cosine distance is inexpensive for 244 entries and stable under locale filtering.

-- No names, GitHub handles, prompts, code, full model answers or trace values.
CREATE TABLE IF NOT EXISTS step_ai.generation (
    request_id text PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT now(),
    problem_id integer NOT NULL,
    locale text NOT NULL,
    intent text NOT NULL,
    level text NOT NULL,
    engine text NOT NULL,
    model text NOT NULL,
    catalog_version text NOT NULL,
    reason text NOT NULL,
    elapsed_ms integer NOT NULL CHECK (elapsed_ms>=0),
    tokens integer NOT NULL CHECK (tokens>=0),
    references_used smallint NOT NULL,
    has_run boolean NOT NULL,
    has_trace boolean NOT NULL
);
CREATE INDEX IF NOT EXISTS step_generation_recent ON step_ai.generation(created_at DESC);
CREATE TABLE IF NOT EXISTS step_ai.preference (
    subject text PRIMARY KEY CHECK (subject ~ '^[0-9a-f]{64}$'),
    epoch uuid DEFAULT gen_random_uuid() NOT NULL,
    enabled_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS step_ai.review (
    subject text REFERENCES step_ai.preference(subject) ON DELETE CASCADE,
    problem_id integer NOT NULL,
    requests integer NOT NULL DEFAULT 0,
    failed_runs integer NOT NULL DEFAULT 0,
    category text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(subject, problem_id)
);
CREATE INDEX IF NOT EXISTS step_memory_recent ON step_ai.review(subject, updated_at DESC);
CREATE TABLE IF NOT EXISTS step_ai.experiment (
    id uuid PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT now(),
    version text NOT NULL,
    policy text NOT NULL
);
CREATE TABLE IF NOT EXISTS step_ai.result (
    experiment uuid REFERENCES step_ai.experiment(id) ON DELETE CASCADE,
    problem_id integer NOT NULL,
    locale text NOT NULL,
    scene text NOT NULL,
    engine text NOT NULL,
    checks jsonb NOT NULL,
    passed boolean NOT NULL,
    PRIMARY KEY(experiment,problem_id,locale,scene)
);

-- This projection has its own consumer group and receipt table. It never receives learner identities.
CREATE TABLE IF NOT EXISTS step_ai.receipt (
    event_id text PRIMARY KEY,
    received_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS step_ai.activity (
    day date NOT NULL,
    problem_id integer NOT NULL,
    outcome text NOT NULL,
    events bigint NOT NULL,
    PRIMARY KEY(day, problem_id, outcome)
);
CREATE TABLE IF NOT EXISTS step_ai.rejected (
    topic text NOT NULL,
    partition_id integer NOT NULL,
    record_offset bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(topic, partition_id, record_offset)
);
