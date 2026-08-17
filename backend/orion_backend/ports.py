"""Typed infrastructure ports shared by future application services."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Literal, Protocol


@dataclass(frozen=True, slots=True)
class EvaluationJob:
    """Durable work envelope for a live bounded-agent operation.

    The job stores only the normalized command payload and routing metadata.
    The completed snapshot remains the learner-facing source of truth in the
    session projection; this record is the retry-safe bridge between the API
    request and the asynchronous Lambda worker. Map jobs carry a private
    ``_orion_job_type`` marker so the existing additive table can process both
    map proposals and teach-back evaluations without a schema fork.
    """

    job_id: str
    session_id: str
    learner_id: str
    idempotency_key: str
    command_id: str
    command_fingerprint: str
    expected_snapshot_version: int
    command_payload: dict[str, Any]
    status: Literal["queued", "running", "succeeded", "failed"] = "queued"
    error_message: str | None = None
    updated_at: datetime = field(default_factory=lambda: datetime.now(UTC))


@dataclass(frozen=True, slots=True)
class VectorEmbedding:
    embedding_id: str
    learner_id: str
    concept_id: str
    source_event_id: str
    embedding: tuple[float, ...]
    embedding_model: str
    memory_status: str
    searchable: bool = True
    consented: bool = True
    gap_id: str | None = None
    created_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class VectorSearchFilters:
    learner_id: str
    concept_id: str
    allowed_statuses: tuple[str, ...] = ("CONFIRMED", "REPAIRED")
    require_searchable: bool = True
    require_consented: bool = True
    limit: int = 10


@dataclass(frozen=True, slots=True)
class VectorSearchResult:
    embedding_id: str
    source_event_id: str
    learner_id: str
    concept_id: str
    memory_status: str
    distance: float
    gap_id: str | None = None


class VectorMemoryStore(Protocol):
    """Authoritative vector-memory port; retrieval remains policy-filtered."""

    def insert(self, record: VectorEmbedding) -> None: ...

    def search(
        self, query_embedding: Sequence[float], filters: VectorSearchFilters
    ) -> list[VectorSearchResult]: ...

    def tombstone(self, embedding_id: str) -> None: ...


@dataclass(frozen=True, slots=True)
class StoredObject:
    key: str
    version_id: str
    checksum_sha256: str
    content_type: str
    size_bytes: int
    metadata: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class ObjectPayload:
    object: StoredObject
    body: bytes


class ObjectStore(Protocol):
    """Versioned artifact port implemented by mock, LocalStack, and S3 adapters."""

    def put_artifact(
        self,
        key: str,
        body: bytes,
        *,
        content_type: str = "application/octet-stream",
        metadata: dict[str, str] | None = None,
    ) -> StoredObject: ...

    def head_artifact(self, key: str, *, version_id: str | None = None) -> StoredObject: ...

    def get_artifact(self, key: str, *, version_id: str | None = None) -> ObjectPayload: ...

    def delete_artifact(self, key: str, *, version_id: str) -> None: ...

    def create_download_url(
        self, key: str, *, version_id: str | None = None, expires_seconds: int = 300
    ) -> str: ...


@dataclass(frozen=True, slots=True)
class McpRetrievalRequest:
    tool_name: str
    learner_id: str
    concept_id: str | None = None
    limit: int = 10
    allowed_statuses: tuple[str, ...] = ("CONFIRMED", "REPAIRED")


@dataclass(frozen=True, slots=True)
class McpRetrievalResult:
    tool_name: str
    records: tuple[dict[str, object], ...]
    structured: bool
    provenance: dict[str, str]
    provider_tool_name: str | None = None


class ReadOnlyMcpRetrieval(Protocol):
    """Only retrieval operations are exposed to the bounded agent."""

    async def retrieve(self, request: McpRetrievalRequest) -> McpRetrievalResult: ...
