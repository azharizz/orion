CREATE TABLE IF NOT EXISTS {{SCHEMA}}.memory_embedding (
    embedding_id STRING PRIMARY KEY,
    learner_id STRING NOT NULL REFERENCES {{SCHEMA}}.learner (learner_id),
    concept_id STRING NOT NULL REFERENCES {{SCHEMA}}.concept (concept_id),
    source_event_id STRING NOT NULL,
    gap_id STRING NULL REFERENCES {{SCHEMA}}.learning_gap (gap_id),
    memory_status STRING NOT NULL,
    searchable BOOL NOT NULL DEFAULT TRUE,
    consented BOOL NOT NULL DEFAULT TRUE,
    embedding VECTOR({{EMBEDDING_DIMENSIONS}}) NOT NULL,
    embedding_model STRING NOT NULL,
    embedding_dimensions INT8 NOT NULL,
    distance_metric STRING NOT NULL DEFAULT 'cosine',
    tombstoned_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT memory_embedding_dimension_check
        CHECK (embedding_dimensions = {{EMBEDDING_DIMENSIONS}})
);
