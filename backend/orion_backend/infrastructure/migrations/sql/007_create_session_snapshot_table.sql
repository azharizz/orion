CREATE TABLE IF NOT EXISTS {{SCHEMA}}.session_snapshot (
    session_id STRING PRIMARY KEY,
    learner_id STRING NOT NULL,
    snapshot_version INT8 NOT NULL DEFAULT 0,
    snapshot_payload JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS session_snapshot_learner_idx
    ON {{SCHEMA}}.session_snapshot (learner_id, updated_at);
