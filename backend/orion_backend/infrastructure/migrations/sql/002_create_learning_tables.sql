CREATE TABLE IF NOT EXISTS {{SCHEMA}}.learner (
    learner_id STRING PRIMARY KEY,
    consent_status STRING NOT NULL DEFAULT 'allowed',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS {{SCHEMA}}.concept (
    concept_id STRING PRIMARY KEY,
    concept_family STRING NOT NULL,
    rubric_version STRING NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS {{SCHEMA}}.learning_goal (
    goal_id STRING PRIMARY KEY,
    learner_id STRING NOT NULL REFERENCES {{SCHEMA}}.learner (learner_id),
    topic STRING NOT NULL,
    desired_outcome STRING NOT NULL,
    audience STRING NOT NULL,
    background STRING NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS {{SCHEMA}}.learning_map_revision (
    map_id STRING NOT NULL,
    revision INT8 NOT NULL,
    goal_id STRING NOT NULL REFERENCES {{SCHEMA}}.learning_goal (goal_id),
    status STRING NOT NULL,
    proposal_id STRING NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (map_id, revision)
);

CREATE TABLE IF NOT EXISTS {{SCHEMA}}.learning_map_node (
    node_id STRING PRIMARY KEY,
    map_id STRING NOT NULL,
    revision INT8 NOT NULL,
    kind STRING NOT NULL,
    label STRING NOT NULL,
    detail STRING NOT NULL,
    status STRING NOT NULL,
    source STRING NOT NULL,
    FOREIGN KEY (map_id, revision)
        REFERENCES {{SCHEMA}}.learning_map_revision (map_id, revision)
);

CREATE TABLE IF NOT EXISTS {{SCHEMA}}.learning_map_relationship (
    relationship_id STRING PRIMARY KEY,
    map_id STRING NOT NULL,
    revision INT8 NOT NULL,
    from_node_id STRING NOT NULL REFERENCES {{SCHEMA}}.learning_map_node (node_id),
    to_node_id STRING NOT NULL REFERENCES {{SCHEMA}}.learning_map_node (node_id),
    relationship_type STRING NOT NULL,
    status STRING NOT NULL,
    FOREIGN KEY (map_id, revision)
        REFERENCES {{SCHEMA}}.learning_map_revision (map_id, revision)
);

CREATE TABLE IF NOT EXISTS {{SCHEMA}}.teach_back_attempt (
    attempt_id STRING PRIMARY KEY,
    learner_id STRING NOT NULL REFERENCES {{SCHEMA}}.learner (learner_id),
    concept_id STRING NOT NULL REFERENCES {{SCHEMA}}.concept (concept_id),
    mission_id STRING NOT NULL,
    response_text STRING NOT NULL,
    confidence DECIMAL NOT NULL,
    prompt_version STRING NOT NULL,
    rubric_result JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS {{SCHEMA}}.evaluation_proposal (
    proposal_id STRING PRIMARY KEY,
    attempt_id STRING NOT NULL REFERENCES {{SCHEMA}}.teach_back_attempt (attempt_id),
    approval_status STRING NOT NULL DEFAULT 'pending',
    payload JSONB NOT NULL,
    agent_version STRING NOT NULL,
    rubric_version STRING NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS {{SCHEMA}}.learning_gap (
    gap_id STRING PRIMARY KEY,
    learner_id STRING NOT NULL REFERENCES {{SCHEMA}}.learner (learner_id),
    concept_id STRING NOT NULL REFERENCES {{SCHEMA}}.concept (concept_id),
    source_attempt_id STRING NOT NULL REFERENCES {{SCHEMA}}.teach_back_attempt (attempt_id),
    gap_type STRING NOT NULL,
    gap_text STRING NOT NULL,
    confidence STRING NOT NULL,
    gap_status STRING NOT NULL DEFAULT 'HYPOTHESIS',
    corrected_value STRING NULL,
    searchable BOOL NOT NULL DEFAULT FALSE,
    tombstoned_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS {{SCHEMA}}.intervention (
    intervention_id STRING PRIMARY KEY,
    gap_id STRING NOT NULL REFERENCES {{SCHEMA}}.learning_gap (gap_id),
    intervention_type STRING NOT NULL,
    prompt_payload JSONB NOT NULL,
    outcome STRING NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS {{SCHEMA}}.mission_projection (
    learner_id STRING NOT NULL REFERENCES {{SCHEMA}}.learner (learner_id),
    concept_id STRING NOT NULL REFERENCES {{SCHEMA}}.concept (concept_id),
    projection_version INT8 NOT NULL,
    mission_payload JSONB NOT NULL,
    source_event_id STRING NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (learner_id, concept_id)
);
