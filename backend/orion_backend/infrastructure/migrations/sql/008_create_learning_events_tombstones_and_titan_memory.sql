-- Additive event ledger, explicit memory tombstones, and the Titan V2 vector
-- boundary. Migration 004 remains immutable for existing deployments that
-- already own a different vector dimension.
CREATE TABLE IF NOT EXISTS {{SCHEMA}}.learning_event (
    event_id STRING PRIMARY KEY,
    learner_id STRING NOT NULL REFERENCES {{SCHEMA}}.learner (learner_id),
    session_id STRING NOT NULL,
    idempotency_key STRING NOT NULL,
    command_id STRING NOT NULL,
    command_type STRING NOT NULL,
    snapshot_version INT8 NOT NULL,
    source_event_ids STRING[] NOT NULL DEFAULT ARRAY[]::STRING[],
    input_hash STRING NULL,
    output_hash STRING NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (session_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS learning_event_learner_created_idx
    ON {{SCHEMA}}.learning_event (learner_id, created_at);

CREATE TABLE IF NOT EXISTS {{SCHEMA}}.memory_tombstone (
    tombstone_id STRING PRIMARY KEY,
    learner_id STRING NOT NULL REFERENCES {{SCHEMA}}.learner (learner_id),
    concept_id STRING NOT NULL REFERENCES {{SCHEMA}}.concept (concept_id),
    gap_id STRING NULL REFERENCES {{SCHEMA}}.learning_gap (gap_id),
    embedding_id STRING NOT NULL,
    source_event_id STRING NOT NULL,
    replacement_embedding_id STRING NULL,
    reason STRING NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS memory_tombstone_lookup_idx
    ON {{SCHEMA}}.memory_tombstone (learner_id, concept_id, embedding_id);

-- Do not rewrite memory_embedding in place: CockroachDB vector dimensions are
-- part of the column type. New live memory is written here with a hard 1024
-- dimensional Titan V2 contract; the old table remains available for legacy
-- fixtures and already-applied migrations.
CREATE TABLE IF NOT EXISTS {{SCHEMA}}.memory_embedding_titan_v2 (
    embedding_id STRING PRIMARY KEY,
    learner_id STRING NOT NULL REFERENCES {{SCHEMA}}.learner (learner_id),
    concept_id STRING NOT NULL REFERENCES {{SCHEMA}}.concept (concept_id),
    source_event_id STRING NOT NULL,
    gap_id STRING NULL REFERENCES {{SCHEMA}}.learning_gap (gap_id),
    memory_status STRING NOT NULL,
    searchable BOOL NOT NULL DEFAULT TRUE,
    consented BOOL NOT NULL DEFAULT TRUE,
    embedding VECTOR(1024) NOT NULL,
    embedding_model STRING NOT NULL,
    embedding_dimensions INT8 NOT NULL DEFAULT 1024,
    distance_metric STRING NOT NULL DEFAULT 'cosine',
    tombstoned_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT titan_v2_embedding_model_check
        CHECK (embedding_model = 'amazon.titan-embed-text-v2:0'),
    CONSTRAINT titan_v2_embedding_dimension_check
        CHECK (embedding_dimensions = 1024)
);

CREATE INDEX IF NOT EXISTS memory_embedding_titan_v2_eligibility_idx
    ON {{SCHEMA}}.memory_embedding_titan_v2
        (learner_id, concept_id, memory_status, searchable, consented);

CREATE VECTOR INDEX memory_embedding_titan_v2_vector_idx
    ON {{SCHEMA}}.memory_embedding_titan_v2 (
        learner_id,
        concept_id,
        embedding vector_cosine_ops
    );
