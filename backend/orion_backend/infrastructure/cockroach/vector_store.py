"""psycopg-backed vector memory adapter."""

from __future__ import annotations

from collections.abc import Sequence

from ...errors import AdapterValidationError
from ...ports import VectorEmbedding, VectorSearchFilters, VectorSearchResult
from .connection import CockroachConnectionFactory
from .vector_sql import (
    build_embedding_insert_sql,
    build_embedding_search_sql,
    build_embedding_tombstone_sql,
    build_memory_tombstone_insert_sql,
    embedding_table_for_dimensions,
    validate_vector,
    vector_literal,
)


class CockroachVectorMemoryStore:
    """Persist and retrieve embeddings with relational eligibility filters."""

    def __init__(
        self,
        connection_factory: CockroachConnectionFactory,
        *,
        dimensions: int,
        schema: str = "orion",
    ) -> None:
        self._connection_factory = connection_factory
        self._dimensions = dimensions
        self._schema = schema
        self._table = embedding_table_for_dimensions(dimensions)

    def insert(self, record: VectorEmbedding) -> None:
        embedding = validate_vector(record.embedding, self._dimensions)
        params = {
            "embedding_id": record.embedding_id,
            "learner_id": record.learner_id,
            "concept_id": record.concept_id,
            "source_event_id": record.source_event_id,
            "gap_id": record.gap_id,
            "memory_status": record.memory_status,
            "searchable": record.searchable,
            "consented": record.consented,
            "embedding": vector_literal(embedding, self._dimensions),
            "embedding_model": record.embedding_model,
            "embedding_dimensions": self._dimensions,
            "distance_metric": "cosine",
        }
        with self._connection_factory.connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    build_embedding_insert_sql(
                        self._dimensions, schema=self._schema, table=self._table
                    ),
                    params,
                )

    def search(
        self, query_embedding: Sequence[float], filters: VectorSearchFilters
    ) -> list[VectorSearchResult]:
        if not 1 <= filters.limit <= 100:
            raise AdapterValidationError("vector search limit must be between 1 and 100")
        params = {
            "query_embedding": vector_literal(query_embedding, self._dimensions),
            "learner_id": filters.learner_id,
            "concept_id": filters.concept_id,
            "allowed_statuses": list(filters.allowed_statuses),
            "require_searchable": filters.require_searchable,
            "require_consented": filters.require_consented,
            "limit": filters.limit,
        }
        with self._connection_factory.connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    build_embedding_search_sql(
                        self._dimensions, schema=self._schema, table=self._table
                    ),
                    params,
                )
                rows = cursor.fetchall()
        return [
            VectorSearchResult(
                embedding_id=str(row[0]),
                source_event_id=str(row[1]),
                learner_id=str(row[2]),
                concept_id=str(row[3]),
                memory_status=str(row[4]),
                distance=float(row[5]),
                gap_id=str(row[6]) if row[6] is not None else None,
            )
            for row in rows
        ]

    def tombstone(self, embedding_id: str) -> None:
        with self._connection_factory.connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    build_memory_tombstone_insert_sql(
                        schema=self._schema,
                        table=self._table,
                    ),
                    {
                        "tombstone_id": embedding_id,
                        "embedding_id": embedding_id,
                        "replacement_embedding_id": None,
                        "reason": "direct-tombstone",
                    },
                )
                cursor.execute(
                    build_embedding_tombstone_sql(schema=self._schema, table=self._table),
                    {"embedding_id": embedding_id},
                )
