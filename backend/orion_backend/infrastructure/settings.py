"""Infrastructure-only environment settings.

The application scaffold may have its own settings model. Keeping provider
selection here avoids making infrastructure adapters depend on application
frameworks or exposing secrets through application responses.
"""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass, field

from ..errors import ConfigurationError


def _bool(value: str | None, default: bool) -> bool:
    if value is None or value == "":
        return default
    normalized = value.strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise ConfigurationError("ENABLE_MOCK_DATA must be boolean")


def _int(value: str | None, name: str, required: bool) -> int | None:
    if not value:
        if required:
            raise ConfigurationError(f"{name} is required when mock data is disabled")
        return None
    try:
        parsed = int(value)
    except ValueError as exc:
        raise ConfigurationError(f"{name} must be a positive integer") from exc
    if parsed <= 0:
        raise ConfigurationError(f"{name} must be a positive integer")
    return parsed


@dataclass(frozen=True, slots=True)
class InfrastructureSettings:
    """Provider settings with secret fields excluded from repr."""

    enable_mock_data: bool = True
    database_url: str | None = field(default=None, repr=False)
    database_schema: str = "orion"
    embedding_base_url: str | None = None
    embedding_model: str | None = None
    embedding_dimensions: int | None = None
    cockroach_mcp_url: str | None = None
    cockroach_mcp_token: str | None = field(default=None, repr=False)
    object_store_provider: str = "mock"
    s3_endpoint_url: str = "http://localhost:4566"
    s3_bucket: str = "orion-local"
    s3_region: str = "us-east-1"
    s3_access_key_id: str | None = field(default=None, repr=False)
    s3_secret_access_key: str | None = field(default=None, repr=False)
    s3_force_path_style: bool = True

    @classmethod
    def from_env(cls, environ: Mapping[str, str] | None = None) -> InfrastructureSettings:
        values = os.environ if environ is None else environ
        enable_mock = _bool(values.get("ENABLE_MOCK_DATA"), True)
        provider = values.get("OBJECT_STORE_PROVIDER", "mock").strip().lower()
        if provider not in {"mock", "localstack", "s3"}:
            raise ConfigurationError("OBJECT_STORE_PROVIDER must be mock, localstack, or s3")
        settings = cls(
            enable_mock_data=enable_mock,
            database_url=values.get("DATABASE_URL") or None,
            database_schema=values.get("DATABASE_SCHEMA", "orion"),
            embedding_base_url=values.get("EMBEDDING_BASE_URL") or None,
            embedding_model=values.get("EMBEDDING_MODEL") or None,
            embedding_dimensions=_int(
                values.get("EMBEDDING_DIMENSIONS")
                or values.get("BEDROCK_EMBEDDING_DIMENSIONS"),
                "EMBEDDING_DIMENSIONS",
                False,
            ),
            cockroach_mcp_url=values.get("COCKROACH_MCP_URL") or None,
            cockroach_mcp_token=values.get("COCKROACH_MCP_TOKEN") or None,
            object_store_provider=provider,
            s3_endpoint_url=values.get("S3_ENDPOINT_URL") or "http://localhost:4566",
            s3_bucket=values.get("S3_BUCKET") or "orion-local",
            s3_region=values.get("S3_REGION") or "us-east-1",
            s3_access_key_id=values.get("S3_ACCESS_KEY_ID") or None,
            s3_secret_access_key=values.get("S3_SECRET_ACCESS_KEY") or None,
            s3_force_path_style=_bool(values.get("S3_FORCE_PATH_STYLE"), True),
        )
        settings.validate()
        return settings

    def validate(self) -> None:
        if not self.database_schema.isidentifier():
            raise ConfigurationError("DATABASE_SCHEMA must be a simple SQL identifier")
        if not self.enable_mock_data and not self.database_url:
            raise ConfigurationError("DATABASE_URL is required when ENABLE_MOCK_DATA=false")
        if not self.enable_mock_data and self.object_store_provider == "s3":
            if self.s3_access_key_id or self.s3_secret_access_key:
                raise ConfigurationError(
                    "static S3 credentials are only permitted for LocalStack; "
                    "the AWS S3 provider uses the boto3 default credential chain"
                )

    def safe_runtime(self) -> dict[str, str]:
        if self.enable_mock_data:
            return {
                "data_mode": "mock",
                "agent_mode": "mock",
                "database_mode": "mock",
                "vector_mode": "simulated",
                "mcp_mode": "simulated",
                "artifact_mode": "mock",
            }
        return {
            "data_mode": "live",
            "agent_mode": "live",
            "database_mode": "cockroach",
            "vector_mode": "cockroach",
            "mcp_mode": "available" if self.cockroach_mcp_url else "unavailable",
            "artifact_mode": self.object_store_provider,
        }
