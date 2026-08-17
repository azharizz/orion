-- CockroachDB's distributed vector index uses equality prefix columns to
-- narrow a learner/concept search before vector ranking. The <=> operator in
-- the repository query requests cosine distance. Do not enable the cluster
-- setting automatically; preflight must report it first.
CREATE VECTOR INDEX memory_embedding_vector_idx
    ON {{SCHEMA}}.memory_embedding (
        learner_id,
        concept_id,
        embedding vector_cosine_ops
    );
