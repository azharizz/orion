"""Provider selection with explicit mock/live semantics."""

from __future__ import annotations

from ...errors import ConfigurationError
from ...ports import ObjectStore
from ..settings import InfrastructureSettings
from .boto3_store import LocalStackObjectStore, S3ObjectStore
from .mock_store import MockObjectStore


def build_object_store(settings: InfrastructureSettings) -> ObjectStore:
    if settings.enable_mock_data:
        return MockObjectStore()
    if settings.object_store_provider == "localstack":
        return LocalStackObjectStore(
            bucket=settings.s3_bucket,
            region=settings.s3_region,
            endpoint_url=settings.s3_endpoint_url,
            access_key_id=settings.s3_access_key_id or "test",
            secret_access_key=settings.s3_secret_access_key or "test",
            force_path_style=settings.s3_force_path_style,
        )
    if settings.object_store_provider == "s3":
        if settings.s3_access_key_id or settings.s3_secret_access_key:
            raise ConfigurationError(
                "static S3 credentials are only permitted for LocalStack; "
                "the AWS S3 provider uses the boto3 default credential chain"
            )
        return S3ObjectStore(
            bucket=settings.s3_bucket,
            region=settings.s3_region,
            endpoint_url=None,
            access_key_id=None,
            secret_access_key=None,
            force_path_style=settings.s3_force_path_style,
        )
    raise ConfigurationError("unsupported object-store provider")
