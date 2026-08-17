from __future__ import annotations

import os

import pytest

from orion_backend.infrastructure.object_store import LocalStackObjectStore


def test_localstack_versioning_and_checksum() -> None:
    if os.getenv("RUN_ORION_LOCALSTACK") != "1":
        pytest.skip("set RUN_ORION_LOCALSTACK=1 to enable LocalStack integration tests")
    store = LocalStackObjectStore(
        bucket=os.getenv("S3_BUCKET", "orion-local-test"),
        endpoint_url=os.getenv("S3_ENDPOINT_URL", "http://localhost:4566"),
    )
    store.ensure_bucket()
    first = store.put_artifact("integration/passport.json", b"first")
    second = store.put_artifact("integration/passport.json", b"second")
    assert first.version_id != second.version_id
    first_payload = store.get_artifact("integration/passport.json", version_id=first.version_id)
    second_payload = store.get_artifact("integration/passport.json", version_id=second.version_id)
    second_head = store.head_artifact("integration/passport.json", version_id=second.version_id)
    download_url = store.create_download_url(
        "integration/passport.json", version_id=second.version_id, expires_seconds=60
    )
    assert first_payload.body == b"first"
    assert second_payload.body == b"second"
    assert second_head.checksum_sha256 == second.checksum_sha256
    assert "integration/passport.json" in download_url
