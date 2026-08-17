"""CockroachDB connection, preflight, vector SQL, and repository adapters."""

from .connection import CockroachConnectionFactory
from .preflight import CockroachPreflight, PreflightReport
from .snapshot_repository import CockroachSnapshotRepository
from .vector_sql import (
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
from .vector_store import CockroachVectorMemoryStore

__all__ = [
    "CockroachConnectionFactory",
    "CockroachPreflight",
    "CockroachVectorMemoryStore",
    "CockroachSnapshotRepository",
    "PreflightReport",
    "build_embedding_insert_sql",
    "build_embedding_search_sql",
    "build_embedding_tombstone_sql",
    "build_memory_tombstone_insert_sql",
    "embedding_table_for_dimensions",
    "TITAN_V2_EMBEDDING_DIMENSIONS",
    "TITAN_V2_EMBEDDING_MODEL",
    "validate_vector",
    "vector_literal",
]
