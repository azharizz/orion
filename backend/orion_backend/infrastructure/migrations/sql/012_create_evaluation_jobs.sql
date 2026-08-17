-- Durable live AI work queue. The session snapshot remains the public
-- projection; this table lets the API return before model inference finishes.
CREATE TABLE IF NOT EXISTS {{SCHEMA}}.evaluation_job (
    job_id STRING PRIMARY KEY,
    session_id STRING NOT NULL,
    learner_id STRING NOT NULL,
    idempotency_key STRING NOT NULL,
    command_id STRING NOT NULL,
    command_fingerprint STRING NOT NULL,
    expected_snapshot_version INT8 NOT NULL,
    command_payload JSONB NOT NULL,
    status STRING NOT NULL DEFAULT 'queued',
    error_message STRING NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at TIMESTAMPTZ NULL,
    CONSTRAINT evaluation_job_status_check
        CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
    UNIQUE (session_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS evaluation_job_session_status_idx
    ON {{SCHEMA}}.evaluation_job (session_id, status, updated_at);

CREATE INDEX IF NOT EXISTS evaluation_job_learner_created_idx
    ON {{SCHEMA}}.evaluation_job (learner_id, created_at);
