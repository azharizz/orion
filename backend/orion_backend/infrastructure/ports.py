from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol


class ProviderNotConfigured(RuntimeError):
    """Raised until a real provider adapter is explicitly configured."""


class VectorMemoryPort(Protocol):
    def search_approved_memory(self, *, learner_id: str, concept_id: str, query_vector: list[float], limit: int) -> list[dict[str, object]]:
        ...


class McpRetrievalPort(Protocol):
    def search_approved_memory(self, *, learner_id: str, concept_id: str, limit: int) -> list[dict[str, object]]:
        ...


class ObjectStorePort(Protocol):
    def put_artifact(self, *, key: str, payload: bytes, content_type: str) -> dict[str, str]:
        ...

    def create_download_url(self, *, key: str, version_id: str, expires_seconds: int) -> str:
        ...


@dataclass(frozen=True)
class ProviderModes:
    database: str
    vector: str
    mcp: str
    artifact: str
