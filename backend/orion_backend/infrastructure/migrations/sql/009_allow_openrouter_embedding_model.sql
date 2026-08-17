-- The additive 1024-dimensional memory table was introduced for Titan V2.
-- OpenRouter is now the active provider, while Titan remains a future-only
-- option, so keep both explicitly supported models in the same vector space.
ALTER TABLE IF EXISTS {{SCHEMA}}.memory_embedding_titan_v2
    DROP CONSTRAINT IF EXISTS titan_v2_embedding_model_check;

ALTER TABLE IF EXISTS {{SCHEMA}}.memory_embedding_titan_v2
    ADD CONSTRAINT titan_v2_embedding_model_check
    CHECK (embedding_model IN (
        'amazon.titan-embed-text-v2:0',
        'openai/text-embedding-3-small'
    ));
