from __future__ import annotations

import pytest

from orion_backend.errors import ConfigurationError
from orion_backend.infrastructure.object_store import S3ObjectStore, build_object_store
from orion_backend.infrastructure.settings import InfrastructureSettings


def test_mock_configuration_is_safe_and_redacted() -> None:
    settings = InfrastructureSettings.from_env(
        {
            "ENABLE_MOCK_DATA": "true",
            "MODEL_API_KEY": "never-return-this",
            "DATABASE_URL": "postgresql://secret@db.invalid/orion",
            "OBJECT_STORE_PROVIDER": "mock",
        }
    )

    assert settings.safe_runtime() == {
        "data_mode": "mock",
        "agent_mode": "mock",
        "database_mode": "mock",
        "vector_mode": "simulated",
        "mcp_mode": "simulated",
        "artifact_mode": "mock",
    }
    assert "secret" not in repr(settings)
    assert "never-return-this" not in repr(settings)
    assert "postgresql" not in str(settings.safe_runtime())


def test_live_configuration_requires_server_providers() -> None:
    with pytest.raises(ConfigurationError, match="DATABASE_URL"):
        InfrastructureSettings.from_env({"ENABLE_MOCK_DATA": "false"})


def test_localstack_defaults_are_explicit() -> None:
    settings = InfrastructureSettings.from_env(
        {"ENABLE_MOCK_DATA": "true", "OBJECT_STORE_PROVIDER": "localstack"}
    )
    assert settings.s3_endpoint_url == "http://localhost:4566"
    assert settings.safe_runtime()["artifact_mode"] == "mock"


def test_live_s3_uses_the_boto3_default_credential_chain() -> None:
    settings = InfrastructureSettings.from_env(
        {
            "ENABLE_MOCK_DATA": "false",
            "DATABASE_URL": "postgresql://db.invalid/orion",
            "OBJECT_STORE_PROVIDER": "s3",
            "S3_BUCKET": "orion-artifacts-example",
            "S3_REGION": "us-east-1",
            "S3_FORCE_PATH_STYLE": "false",
        }
    )

    store = build_object_store(settings)

    assert isinstance(store, S3ObjectStore)
    assert store._access_key_id is None
    assert store._secret_access_key is None


def test_live_s3_rejects_static_credentials() -> None:
    with pytest.raises(ConfigurationError, match="only permitted for LocalStack"):
        InfrastructureSettings.from_env(
            {
                "ENABLE_MOCK_DATA": "false",
                "DATABASE_URL": "postgresql://db.invalid/orion",
                "OBJECT_STORE_PROVIDER": "s3",
                "S3_ACCESS_KEY_ID": "AKIAEXAMPLE",
                "S3_SECRET_ACCESS_KEY": "example-secret",
            }
        )


def test_bedrock_embedding_dimension_alias_is_accepted_by_migration_settings() -> None:
    settings = InfrastructureSettings.from_env(
        {
            "ENABLE_MOCK_DATA": "false",
            "DATABASE_URL": "postgresql://db.invalid/orion",
            "BEDROCK_EMBEDDING_DIMENSIONS": "1024",
            "OBJECT_STORE_PROVIDER": "s3",
            "S3_BUCKET": "orion-artifacts-example",
        }
    )

    assert settings.embedding_dimensions == 1024
