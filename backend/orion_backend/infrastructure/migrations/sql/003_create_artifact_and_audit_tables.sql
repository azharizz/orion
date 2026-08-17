CREATE TABLE IF NOT EXISTS {{SCHEMA}}.artifact_manifest (
    artifact_id STRING PRIMARY KEY,
    learner_id STRING NOT NULL REFERENCES {{SCHEMA}}.learner (learner_id),
    source_event_ids STRING[] NOT NULL,
    object_key STRING NOT NULL,
    object_version_id STRING NULL,
    checksum_sha256 STRING NULL,
    artifact_status STRING NOT NULL DEFAULT 'PENDING',
    storage_provider STRING NOT NULL,
    failure_message STRING NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS {{SCHEMA}}.audit_event (
    event_id STRING PRIMARY KEY,
    learner_id STRING NULL,
    session_id STRING NULL,
    actor STRING NOT NULL,
    action STRING NOT NULL,
    provider STRING NOT NULL,
    source_event_ids STRING[] NOT NULL DEFAULT ARRAY[]::STRING[],
    input_hash STRING NULL,
    output_hash STRING NULL,
    payload JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS {{SCHEMA}}.idempotency_key (
    learner_id STRING NOT NULL,
    command_id STRING NOT NULL,
    response_hash STRING NOT NULL,
    response_payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (learner_id, command_id)
);
