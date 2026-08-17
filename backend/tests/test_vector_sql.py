from __future__ import annotations

import math
from contextlib import contextmanager

import pytest

from orion_backend.errors import AdapterValidationError
from orion_backend.infrastructure.cockroach.vector_sql import (
    TITAN_V2_EMBEDDING_DIMENSIONS,
    TITAN_V2_EMBEDDING_MODEL,
    build_embedding_insert_sql,
    build_embedding_search_sql,
    build_embedding_tombstone_sql,
    build_memory_tombstone_insert_sql,
    embedding_table_for_dimensions,
    validate_vector,
    vector_literal,
)
from orion_backend.infrastructure.cockroach.vector_store import CockroachVectorMemoryStore
from orion_backend.ports import VectorSearchFilters


class _Cursor:
    def __init__(self) -> None:
        self.rows = [("embedding-1", "attempt-1", "learner-1", "concept-1", "CONFIRMED", 0.125, "gap-1")]
        self.sql = ""
        self.params: dict[str, object] = {}

    def __enter__(self) -> _Cursor:
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def execute(self, sql: str, params: dict[str, object]) -> None:
        self.sql = sql
        self.params = params

    def fetchall(self) -> list[tuple[object, ...]]:
        return self.rows


class _Connection:
    def __init__(self, cursor: _Cursor) -> None:
        self._cursor = cursor

    def __enter__(self) -> _Connection:
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def cursor(self) -> _Cursor:
        return self._cursor


class _Factory:
    def __init__(self) -> None:
        self.cursor = _Cursor()

    @contextmanager
    def connection(self):
        yield _Connection(self.cursor)


def test_vector_literal_enforces_fixed_dimension_and_finite_values() -> None:
    assert vector_literal([1, 0.25, -2], 3) == "[1,0.25,-2]"
    with pytest.raises(AdapterValidationError, match="configured dimension"):
        validate_vector([1, 2], 3)
    with pytest.raises(AdapterValidationError, match="finite"):
        validate_vector([math.inf], 1)


def test_vector_sql_has_parameterized_values_and_eligibility_filters() -> None:
    insert_sql = build_embedding_insert_sql(3)
    search_sql = build_embedding_search_sql(3)
    tombstone_sql = build_embedding_tombstone_sql()

    assert "VECTOR(3)" in insert_sql
    assert "%(embedding)s" in insert_sql
    assert "<=>" in search_sql
    assert "learner_id = %(learner_id)s" in search_sql
    assert "memory_status = ANY(%(allowed_statuses)s)" in search_sql
    assert "tombstoned_at IS NULL" in search_sql
    assert "SET searchable = FALSE" in tombstone_sql
    assert "postgresql://" not in insert_sql


def test_titan_v2_uses_the_additive_table_and_runtime_filters() -> None:
    assert embedding_table_for_dimensions(TITAN_V2_EMBEDDING_DIMENSIONS) == (
        "memory_embedding_titan_v2"
    )
    insert_sql = build_embedding_insert_sql(TITAN_V2_EMBEDDING_DIMENSIONS)
    search_sql = build_embedding_search_sql(TITAN_V2_EMBEDDING_DIMENSIONS)
    tombstone_sql = build_memory_tombstone_insert_sql(
        table="memory_embedding_titan_v2"
    )

    assert "memory_embedding_titan_v2" in insert_sql
    assert "VECTOR(1024)" in insert_sql
    assert "learner.consent_status = 'allowed'" in search_sql
    assert "gap.gap_status = ANY(%(allowed_statuses)s)" in search_sql
    assert "gap.tombstoned_at IS NULL" in search_sql
    assert "memory_tombstone" in search_sql
    assert "memory_embedding_titan_v2" in tombstone_sql
    assert TITAN_V2_EMBEDDING_MODEL == "amazon.titan-embed-text-v2:0"


def test_schema_name_is_not_interpolated_without_validation() -> None:
    with pytest.raises(AdapterValidationError, match="schema"):
        build_embedding_search_sql(3, schema="orion; DROP TABLE users")


def test_vector_search_maps_distance_and_gap_columns_correctly() -> None:
    factory = _Factory()
    store = CockroachVectorMemoryStore(factory, dimensions=3)

    result = store.search(
        (1.0, 0.0, 0.0),
        VectorSearchFilters(learner_id="learner-1", concept_id="concept-1"),
    )

    assert result[0].distance == 0.125
    assert result[0].gap_id == "gap-1"
