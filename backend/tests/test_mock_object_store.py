from __future__ import annotations

import pytest

from orion_backend.infrastructure.object_store import MockObjectStore


def test_mock_store_keeps_versioned_objects_and_checksums() -> None:
    store = MockObjectStore()
    first = store.put_artifact("passport/card.json", b"first", content_type="application/json")
    second = store.put_artifact("passport/card.json", b"second", content_type="application/json")

    assert first.version_id == "mock-v1"
    assert second.version_id == "mock-v2"
    assert store.get_artifact("passport/card.json").body == b"second"
    assert store.get_artifact("passport/card.json", version_id=first.version_id).body == b"first"
    assert store.head_artifact("passport/card.json").checksum_sha256 == second.checksum_sha256
    assert store.create_download_url("passport/card.json", version_id=first.version_id).startswith(
        "mock://"
    )


def test_mock_store_rejects_missing_versions() -> None:
    store = MockObjectStore()
    with pytest.raises(RuntimeError, match="not available"):
        store.head_artifact("missing")
