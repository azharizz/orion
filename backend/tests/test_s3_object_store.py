from __future__ import annotations

import pytest
from botocore.exceptions import ClientError

from orion_backend.errors import InfrastructureUnavailableError
from orion_backend.infrastructure.object_store import S3ObjectStore


class _AccessDeniedClient:
    def head_bucket(self, **_kwargs):
        return {}

    def put_object(self, **_kwargs):
        raise ClientError(
            {
                "Error": {"Code": "AccessDenied", "Message": "denied"},
                "ResponseMetadata": {"HTTPStatusCode": 403},
            },
            "PutObject",
        )

    def put_bucket_versioning(self, **_kwargs):
        raise AssertionError("an IaC-managed S3 bucket must not be mutated by Lambda")


class _AlreadyDeletedVersionClient:
    def delete_object(self, **_kwargs):
        raise ClientError(
            {
                "Error": {"Code": "NoSuchVersion", "Message": "version is gone"},
                "ResponseMetadata": {"HTTPStatusCode": 404},
            },
            "DeleteObject",
        )


def test_live_s3_validates_bucket_without_changing_versioning() -> None:
    store = S3ObjectStore(bucket="orion-artifacts", region="us-east-1")
    store._client = _AccessDeniedClient()

    store.ensure_bucket()


def test_live_s3_turns_access_denied_into_a_safe_infrastructure_failure() -> None:
    store = S3ObjectStore(bucket="orion-artifacts", region="us-east-1")
    store._client = _AccessDeniedClient()

    with pytest.raises(
        InfrastructureUnavailableError,
        match="S3 denied put artifact for the configured artifact bucket",
    ) as failure:
        store.put_artifact("passport/card.json", b"artifact")

    assert "AccessDenied" not in str(failure.value)
    assert "orion-artifacts" not in str(failure.value)


def test_live_s3_treats_missing_version_as_an_idempotent_delete() -> None:
    store = S3ObjectStore(bucket="orion-artifacts", region="us-east-1")
    store._client = _AlreadyDeletedVersionClient()

    store.delete_artifact("passport/card.json", version_id="already-deleted")
