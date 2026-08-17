"""Safe fixed-dimension SQL builders for CockroachDB vector memory."""

from __future__ import annotations

import math
from collections.abc import Sequence

from ...errors import AdapterValidationError

MIN_VECTOR_DIMENSIONS = 1
MAX_VECTOR_DIMENSIONS = 16_384
TITAN_V2_EMBEDDING_MODEL = "amazon.titan-embed-text-v2:0"
TITAN_V2_EMBEDDING_DIMENSIONS = 1024
LEGACY_EMBEDDING_TABLE = "memory_embedding"
TITAN_V2_EMBEDDING_TABLE = "memory_embedding_titan_v2"


def embedding_table_for_dimensions(dimension: int) -> str:
    """Select the additive table that owns a fixed vector contract.

    Migration 004 is intentionally immutable. Titan V2 therefore gets its
    own 1024-dimensional table instead of attempting an unsafe in-place
    rewrite of a previously deployed VECTOR(1536) column.
    """

    validate_dimension(dimension)
    return (
        TITAN_V2_EMBEDDING_TABLE
        if dimension == TITAN_V2_EMBEDDING_DIMENSIONS
        else LEGACY_EMBEDDING_TABLE
    )


def validate_dimension(dimension: int) -> int:
    if not isinstance(dimension, int) or isinstance(dimension, bool):
        raise AdapterValidationError("vector dimension must be an integer")
    if not MIN_VECTOR_DIMENSIONS <= dimension <= MAX_VECTOR_DIMENSIONS:
        raise AdapterValidationError(
            f"vector dimension must be between {MIN_VECTOR_DIMENSIONS} and {MAX_VECTOR_DIMENSIONS}"
        )
    return dimension


def validate_vector(values: Sequence[float], dimension: int) -> tuple[float, ...]:
    validate_dimension(dimension)
    if len(values) != dimension:
        raise AdapterValidationError(
            f"vector has {len(values)} values but the configured dimension is {dimension}"
        )
    normalized: list[float] = []
    for value in values:
        if isinstance(value, bool):
            raise AdapterValidationError("vector values must be finite numbers")
        try:
            number = float(value)
        except (TypeError, ValueError) as exc:
            raise AdapterValidationError("vector values must be finite numbers") from exc
        if not math.isfinite(number):
            raise AdapterValidationError("vector values must be finite numbers")
        normalized.append(number)
    return tuple(normalized)


def vector_literal(values: Sequence[float], dimension: int) -> str:
    """Return a pgvector-compatible literal after strict dimension validation."""

    normalized = validate_vector(values, dimension)
    return "[" + ",".join(format(value, ".17g") for value in normalized) + "]"


def _dimension_sql(dimension: int) -> str:
    return str(validate_dimension(dimension))


def _schema_sql(schema: str) -> str:
    if not schema or not schema.isidentifier():
        raise AdapterValidationError("schema must be a simple SQL identifier")
    return schema


def _table_sql(table: str) -> str:
    if not table or not table.isidentifier():
        raise AdapterValidationError("embedding table must be a simple SQL identifier")
    return table


def build_embedding_insert_sql(
    dimension: int,
    *,
    schema: str = "orion",
    table: str | None = None,
) -> str:
    """Build parameterized SQL; only the validated dimension is interpolated."""

    dimension_sql = _dimension_sql(dimension)
    schema_sql = _schema_sql(schema)
    table_sql = _table_sql(table or embedding_table_for_dimensions(dimension))
    return f"""
INSERT INTO {schema_sql}.{table_sql} (
    embedding_id, learner_id, concept_id, source_event_id, gap_id,
    memory_status, searchable, consented, embedding, embedding_model,
    embedding_dimensions, distance_metric
) VALUES (
    %(embedding_id)s, %(learner_id)s, %(concept_id)s, %(source_event_id)s,
    %(gap_id)s, %(memory_status)s, %(searchable)s, %(consented)s,
    CAST(%(embedding)s AS VECTOR({dimension_sql})), %(embedding_model)s,
    %(embedding_dimensions)s, %(distance_metric)s
)
""".strip()


def build_embedding_search_sql(
    dimension: int,
    *,
    schema: str = "orion",
    table: str | None = None,
) -> str:
    """Build a filtered cosine-distance query with a stable parameter surface."""

    dimension_sql = _dimension_sql(dimension)
    schema_sql = _schema_sql(schema)
    table_sql = _table_sql(table or embedding_table_for_dimensions(dimension))
    return f"""
SELECT
    memory.embedding_id, memory.source_event_id, memory.learner_id, memory.concept_id,
    memory.memory_status,
    memory.embedding <=> CAST(%(query_embedding)s AS VECTOR({dimension_sql})) AS distance,
    memory.gap_id
FROM {schema_sql}.{table_sql} AS memory
JOIN {schema_sql}.learner AS learner
  ON learner.learner_id = memory.learner_id
LEFT JOIN {schema_sql}.learning_gap AS gap
  ON gap.gap_id = memory.gap_id
WHERE memory.learner_id = %(learner_id)s
  AND memory.concept_id = %(concept_id)s
  AND memory.memory_status = ANY(%(allowed_statuses)s)
  AND memory.searchable = %(require_searchable)s
  AND memory.consented = %(require_consented)s
  AND learner.consent_status = 'allowed'
  AND memory.tombstoned_at IS NULL
  AND (
      memory.gap_id IS NULL
      OR (
          gap.learner_id = memory.learner_id
          AND gap.concept_id = memory.concept_id
          AND gap.gap_status = ANY(%(allowed_statuses)s)
          AND gap.searchable = %(require_searchable)s
          AND gap.tombstoned_at IS NULL
      )
  )
  AND NOT EXISTS (
      SELECT 1
      FROM {schema_sql}.memory_tombstone AS tombstone
      WHERE tombstone.embedding_id = memory.embedding_id
  )
ORDER BY memory.embedding <=> CAST(%(query_embedding)s AS VECTOR({dimension_sql}))
LIMIT %(limit)s
""".strip()


def build_embedding_tombstone_sql(
    *, schema: str = "orion", table: str = LEGACY_EMBEDDING_TABLE
) -> str:
    schema_sql = _schema_sql(schema)
    table_sql = _table_sql(table)
    return f"""
UPDATE {schema_sql}.{table_sql}
SET searchable = FALSE, tombstoned_at = now()
WHERE embedding_id = %(embedding_id)s AND tombstoned_at IS NULL
""".strip()


def build_memory_tombstone_insert_sql(
    *, schema: str = "orion", table: str = LEGACY_EMBEDDING_TABLE
) -> str:
    """Capture the prior vector before marking it unavailable for retrieval."""

    schema_sql = _schema_sql(schema)
    table_sql = _table_sql(table)
    return f"""
INSERT INTO {schema_sql}.memory_tombstone (
    tombstone_id, learner_id, concept_id, gap_id, embedding_id,
    source_event_id, replacement_embedding_id, reason
)
SELECT
    %(tombstone_id)s, memory.learner_id, memory.concept_id, memory.gap_id,
    memory.embedding_id, memory.source_event_id, %(replacement_embedding_id)s,
    %(reason)s
FROM {schema_sql}.{table_sql} AS memory
WHERE memory.embedding_id = %(embedding_id)s
ON CONFLICT (tombstone_id) DO NOTHING
""".strip()
