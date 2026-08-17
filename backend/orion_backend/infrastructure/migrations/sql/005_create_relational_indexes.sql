CREATE INDEX IF NOT EXISTS memory_embedding_eligibility_idx
    ON {{SCHEMA}}.memory_embedding (learner_id, concept_id, memory_status, searchable, consented);

CREATE INDEX IF NOT EXISTS learning_gap_retrieval_idx
    ON {{SCHEMA}}.learning_gap (learner_id, concept_id, gap_status, searchable, tombstoned_at);

CREATE INDEX IF NOT EXISTS audit_event_learner_created_idx
    ON {{SCHEMA}}.audit_event (learner_id, created_at);
