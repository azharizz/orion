"""Deterministic in-memory versioned object store for local backend tests."""

from __future__ import annotations

import hashlib
import threading
from dataclasses import dataclass
from urllib.parse import quote

from ...errors import AdapterValidationError, InfrastructureError
from ...ports import ObjectPayload, StoredObject


@dataclass(frozen=True, slots=True)
class _StoredBytes:
    object: StoredObject
    body: bytes


class MockObjectStore:
    """Provide versioning and checksums without filesystem or network writes."""

    def __init__(self) -> None:
        self._objects: dict[str, list[_StoredBytes]] = {}
        self._lock = threading.RLock()

    def put_artifact(
        self,
        key: str,
        body: bytes,
        *,
        content_type: str = "application/octet-stream",
        metadata: dict[str, str] | None = None,
    ) -> StoredObject:
        if not key or key.startswith("/"):
            raise AdapterValidationError("artifact key must be non-empty and relative")
        if not isinstance(body, bytes):
            raise AdapterValidationError("artifact body must be bytes")
        with self._lock:
            version_id = f"mock-v{len(self._objects.get(key, [])) + 1}"
            stored = StoredObject(
                key=key,
                version_id=version_id,
                checksum_sha256=hashlib.sha256(body).hexdigest(),
                content_type=content_type,
                size_bytes=len(body),
                metadata=dict(metadata or {}),
            )
            self._objects.setdefault(key, []).append(_StoredBytes(stored, body))
            return stored

    def _find(self, key: str, version_id: str | None) -> _StoredBytes:
        with self._lock:
            versions = self._objects.get(key, [])
            if not versions:
                raise InfrastructureError("artifact object is not available")
            if version_id is None:
                return versions[-1]
            for candidate in versions:
                if candidate.object.version_id == version_id:
                    return candidate
        raise InfrastructureError("artifact object version is not available")

    def head_artifact(self, key: str, *, version_id: str | None = None) -> StoredObject:
        return self._find(key, version_id).object

    def get_artifact(self, key: str, *, version_id: str | None = None) -> ObjectPayload:
        stored = self._find(key, version_id)
        return ObjectPayload(object=stored.object, body=stored.body)

    def delete_artifact(self, key: str, *, version_id: str) -> None:
        with self._lock:
            versions = self._objects.get(key, [])
            self._objects[key] = [candidate for candidate in versions if candidate.object.version_id != version_id]

    def create_download_url(
        self, key: str, *, version_id: str | None = None, expires_seconds: int = 300
    ) -> str:
        if expires_seconds <= 0:
            raise AdapterValidationError("download URL expiry must be positive")
        stored = self._find(key, version_id)
        return f"mock://artifact/{quote(stored.object.key)}?versionId={quote(stored.object.version_id)}"
