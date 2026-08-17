from __future__ import annotations

from functools import lru_cache
from typing import Literal

from pydantic import AliasChoices, Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from .errors import ConfigurationError

DEFAULT_OPENROUTER_MODEL = "deepseek/deepseek-v4-flash-0731"
DEFAULT_OPENROUTER_FALLBACK_MODEL = "qwen/qwen3.7-flash"


class Settings(BaseSettings):
    """Server-only settings. Secret fields are deliberately excluded from runtime status."""

    model_config = SettingsConfigDict(
        env_file=None,
        env_file_encoding="utf-8",
        case_sensitive=False,
        env_ignore_empty=True,
        extra="ignore",
    )

    enable_mock_data: bool = True
    # The browser owns replay fixtures. The backend accepts explicit mock or
    # live operation and refuses to present replay as a provider-backed mode.
    orion_runtime_mode: Literal["mock", "replay", "live"] | None = Field(
        default=None,
        validation_alias=AliasChoices("ORION_RUNTIME_MODE", "RUNTIME_MODE", "orion_runtime_mode"),
    )
    inference_provider: Literal["bedrock", "bedrock-runtime", "openrouter", "openai-compatible"] = "openrouter"
    database_url: SecretStr | None = None
    database_schema: str = "orion"
    aws_profile: str | None = None
    bedrock_region: str = "us-east-1"
    bedrock_model_id: str = "openai.gpt-5.6-luna"
    bedrock_embedding_model_id: str = "amazon.titan-embed-text-v2:0"
    bedrock_embedding_dimensions: int = 1024
    embedding_base_url: str = "https://openrouter.ai/api/v1"
    embedding_model: str = "openai/text-embedding-3-small"
    embedding_dimensions: int = Field(default=1024, gt=0, le=4096)
    model_base_url: str = "https://openrouter.ai/api/v1"
    model_api_key: SecretStr | None = Field(
        default=None,
        validation_alias=AliasChoices("MODEL_API_KEY", "OPENROUTER_API_KEY", "model_api_key"),
    )
    model_name: str = DEFAULT_OPENROUTER_MODEL
    model_fallback_name: str = DEFAULT_OPENROUTER_FALLBACK_MODEL
    # Provider calls run in the asynchronous worker. The HTTP command itself
    # only queues the job, so the model budget can be larger than the API
    # Gateway integration ceiling.
    model_timeout_seconds: float = Field(default=30.0, gt=0, le=60)
    model_fallback_timeout_seconds: float = Field(default=20.0, gt=0, le=60)
    embedding_timeout_seconds: float = Field(default=30.0, gt=0, le=60)
    model_max_input_chars: int = Field(default=32_000, gt=0, le=64_000)
    model_max_output_tokens: int = Field(default=1_536, gt=0, le=8_192)
    mcp_timeout_seconds: float = 8.0
    # Temporary lease for the async worker. A stale job must become a visible,
    # recoverable error before the 60-second worker ceiling.
    evaluation_job_timeout_seconds: float = Field(default=60.0, gt=0, le=60)
    async_worker_function_name: str | None = Field(
        default=None,
        validation_alias=AliasChoices(
            "ORION_ASYNC_WORKER_FUNCTION_NAME",
            "ASYNC_WORKER_FUNCTION_NAME",
            "async_worker_function_name",
        ),
    )
    cockroach_mcp_url: str | None = None
    cockroach_mcp_cluster_id: str | None = None
    cockroach_mcp_database: str = "orion"
    cockroach_mcp_token: SecretStr | None = None
    object_store_provider: Literal["mock", "localstack", "s3"] = "mock"
    s3_endpoint_url: str | None = None
    s3_bucket: str | None = None
    s3_region: str = "us-east-1"
    s3_access_key_id: SecretStr | None = None
    s3_secret_access_key: SecretStr | None = None
    s3_force_path_style: bool = True
    session_signing_secret: SecretStr | None = Field(
        default=None,
        validation_alias=AliasChoices(
            "ORION_SESSION_SIGNING_SECRET",
            "SESSION_SIGNING_SECRET",
            "session_signing_secret",
        ),
    )
    session_ttl_seconds: int = Field(
        default=86400,
        validation_alias=AliasChoices(
            "ORION_SESSION_TTL_SECONDS",
            "SESSION_TTL_SECONDS",
            "session_ttl_seconds",
        ),
    )
    cors_origins: str = "http://localhost:4173,http://127.0.0.1:4173,http://localhost:4174,http://127.0.0.1:4174"

    @model_validator(mode="after")
    def apply_explicit_runtime_mode(self) -> Settings:
        if self.orion_runtime_mode == "replay":
            raise ConfigurationError(
                "ORION_RUNTIME_MODE=replay is client-only; use mock or live for the backend"
            )
        if self.orion_runtime_mode == "live":
            self.enable_mock_data = False
        elif self.orion_runtime_mode == "mock":
            self.enable_mock_data = True
        return self

    @model_validator(mode="after")
    def enforce_openrouter_model_pair(self) -> Settings:
        if self.inference_provider == "openrouter":
            if self.model_name != DEFAULT_OPENROUTER_MODEL:
                raise ConfigurationError(
                    "OpenRouter primary model must be deepseek/deepseek-v4-flash-0731"
                )
            if self.model_fallback_name != DEFAULT_OPENROUTER_FALLBACK_MODEL:
                raise ConfigurationError(
                    "OpenRouter fallback model must be qwen/qwen3.7-flash"
                )
        return self

    @property
    def cors_origin_list(self) -> list[str]:
        return [item.strip() for item in self.cors_origins.split(",") if item.strip()]

    @property
    def has_live_model_config(self) -> bool:
        if self.inference_provider in {"bedrock", "bedrock-runtime"}:
            return bool(self.bedrock_region and self.bedrock_model_id)
        return bool(self.model_base_url and self.model_name and self.model_api_key)

    @property
    def has_live_embedding_config(self) -> bool:
        if self.inference_provider in {"bedrock", "bedrock-runtime"}:
            return bool(
                self.bedrock_region
                and self.bedrock_embedding_model_id
                and self.bedrock_embedding_dimensions
            )
        return bool(
            self.embedding_base_url
            and self.embedding_model
            and self.embedding_dimensions
            and self.model_api_key
        )

    @property
    def active_embedding_model(self) -> str:
        if self.inference_provider in {"bedrock", "bedrock-runtime"}:
            return self.bedrock_embedding_model_id
        return self.embedding_model

    @property
    def active_embedding_dimensions(self) -> int:
        if self.inference_provider in {"bedrock", "bedrock-runtime"}:
            return self.bedrock_embedding_dimensions
        return self.embedding_dimensions

    @property
    def has_cockroach_config(self) -> bool:
        return bool(self.database_url)

    def runtime_status(self) -> dict[str, str]:
        """Return safe capability labels; never serialize settings directly."""

        if self.enable_mock_data:
            return {
                "data_mode": "mock",
                "agent_mode": "mock",
                "database_mode": "mock",
                "vector_mode": "simulated",
                "mcp_mode": "simulated",
                "artifact_mode": "mock",
            }

        mcp_mode = "available" if self.cockroach_mcp_url and self.cockroach_mcp_token else "unavailable"
        artifact_mode = (
            self.object_store_provider
            if self.object_store_provider in {"localstack", "s3"} and self.s3_bucket
            else "unavailable"
        )
        return {
            "data_mode": "live",
            "agent_mode": "live" if self.has_live_model_config else "unavailable",
            "database_mode": "cockroach" if self.has_cockroach_config else "unavailable",
            "vector_mode": "cockroach" if self.has_cockroach_config and self.has_live_embedding_config else "unavailable",
            "mcp_mode": mcp_mode,
            "artifact_mode": artifact_mode,
            "inference_provider": self.inference_provider,
            "model_id": self.bedrock_model_id if self.inference_provider in {"bedrock", "bedrock-runtime"} else (self.model_name or ""),
            "fallback_model_id": self.model_fallback_name if self.inference_provider == "openrouter" else None,
            "region": self.bedrock_region if self.inference_provider in {"bedrock", "bedrock-runtime"} else "global",
            "session_mode": "signed" if self.session_signing_secret else "local",
        }


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()


class BackendSettings(Settings):
    """Compatibility facade for infrastructure-only tests and future adapters.

    The HTTP application uses :class:`Settings`; this facade adds an explicit
    mapping constructor for scripts that should never read a browser `.env`.
    """

    @classmethod
    def from_env(cls, values: dict[str, object] | None = None) -> BackendSettings:
        source = values or {}
        aliases = {
            "ENABLE_MOCK_DATA": "enable_mock_data",
            "ORION_RUNTIME_MODE": "orion_runtime_mode",
            "INFERENCE_PROVIDER": "inference_provider",
            "DATABASE_URL": "database_url",
            "DATABASE_SCHEMA": "database_schema",
            "AWS_PROFILE": "aws_profile",
            "BEDROCK_REGION": "bedrock_region",
            "BEDROCK_MODEL_ID": "bedrock_model_id",
            "BEDROCK_EMBEDDING_MODEL_ID": "bedrock_embedding_model_id",
            "BEDROCK_EMBEDDING_DIMENSIONS": "bedrock_embedding_dimensions",
            "EMBEDDING_BASE_URL": "embedding_base_url",
            "EMBEDDING_MODEL": "embedding_model",
            "EMBEDDING_DIMENSIONS": "embedding_dimensions",
            "MODEL_BASE_URL": "model_base_url",
            "MODEL_API_KEY": "model_api_key",
            "OPENROUTER_API_KEY": "model_api_key",
            "MODEL_NAME": "model_name",
            "MODEL_FALLBACK_NAME": "model_fallback_name",
            "MODEL_TIMEOUT_SECONDS": "model_timeout_seconds",
            "MODEL_FALLBACK_TIMEOUT_SECONDS": "model_fallback_timeout_seconds",
            "EMBEDDING_TIMEOUT_SECONDS": "embedding_timeout_seconds",
            "MODEL_MAX_INPUT_CHARS": "model_max_input_chars",
            "MODEL_MAX_OUTPUT_TOKENS": "model_max_output_tokens",
            "MCP_TIMEOUT_SECONDS": "mcp_timeout_seconds",
            "EVALUATION_JOB_TIMEOUT_SECONDS": "evaluation_job_timeout_seconds",
            "ORION_ASYNC_WORKER_FUNCTION_NAME": "async_worker_function_name",
            "COCKROACH_MCP_URL": "cockroach_mcp_url",
            "COCKROACH_MCP_CLUSTER_ID": "cockroach_mcp_cluster_id",
            "COCKROACH_MCP_DATABASE": "cockroach_mcp_database",
            "COCKROACH_MCP_TOKEN": "cockroach_mcp_token",
            "OBJECT_STORE_PROVIDER": "object_store_provider",
            "S3_ENDPOINT_URL": "s3_endpoint_url",
            "S3_BUCKET": "s3_bucket",
            "S3_REGION": "s3_region",
            "S3_ACCESS_KEY_ID": "s3_access_key_id",
            "S3_SECRET_ACCESS_KEY": "s3_secret_access_key",
            "S3_FORCE_PATH_STYLE": "s3_force_path_style",
            "ORION_SESSION_SIGNING_SECRET": "session_signing_secret",
            "ORION_SESSION_TTL_SECONDS": "session_ttl_seconds",
            "CORS_ORIGINS": "cors_origins",
        }
        normalized = {aliases.get(key, key): value for key, value in source.items()}
        if normalized.get("object_store_provider") == "localstack" and not normalized.get("s3_endpoint_url"):
            normalized["s3_endpoint_url"] = "http://localhost:4566"
        result = cls(**normalized)
        if not result.enable_mock_data and not result.database_url:
            raise ConfigurationError("DATABASE_URL is required when ENABLE_MOCK_DATA=false")
        return result

    def safe_runtime(self) -> dict[str, str]:
        status = self.runtime_status()
        if self.enable_mock_data and self.object_store_provider == "localstack":
            status["artifact_mode"] = "localstack"
        return status

    def __repr__(self) -> str:
        return (
            "BackendSettings("
            f"enable_mock_data={self.enable_mock_data!r}, "
            f"object_store_provider={self.object_store_provider!r}, "
            "secrets=<redacted>)"
        )
