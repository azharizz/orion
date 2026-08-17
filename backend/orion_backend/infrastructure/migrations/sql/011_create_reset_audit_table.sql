-- Anonymous completion marker for a destructive learner reset. It deliberately
-- contains no learner or session identifier and is never used for retrieval.
CREATE TABLE IF NOT EXISTS {{SCHEMA}}.reset_audit (
    reset_id STRING PRIMARY KEY,
    deleted_artifact_count INT8 NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
