from __future__ import annotations

import os

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .agent.live_agent import LiveLearningAgent, OpenAICompatibleGateway
from .api.routes import router
from .application.service import OrionService
from .config import Settings, get_settings
from .errors import ConfigurationError, InfrastructureError
from .infrastructure.bedrock import BedrockMantleGateway, BedrockRuntimeGateway
from .infrastructure.cockroach.connection import CockroachConnectionFactory
from .infrastructure.cockroach.snapshot_repository import CockroachSnapshotRepository
from .infrastructure.cockroach.vector_store import CockroachVectorMemoryStore
from .infrastructure.evaluation_dispatch import (
    LambdaEvaluationDispatcher,
    UnavailableEvaluationDispatcher,
)
from .infrastructure.mcp.client import CockroachManagedMcpClient
from .infrastructure.mock_repository import InMemorySnapshotRepository
from .infrastructure.object_store.boto3_store import LocalStackObjectStore, S3ObjectStore


class _UnavailableLiveDependency:
    """Non-functional sentinel used when strict live startup cannot complete.

    Keeping this sentinel instead of constructing the in-memory repository or
    mock agent makes the live failure boundary auditable. Public service
    methods fail through ``live_error`` before resolving either dependency.
    """

    def __init__(self, message: str) -> None:
        self._message = message

    def __getattr__(self, _name: str):
        raise InfrastructureError(self._message)


def create_app(settings: Settings | None = None, service: OrionService | None = None) -> FastAPI:
    resolved_settings = settings or get_settings()
    resolved_service = service or _build_service(resolved_settings)
    app = FastAPI(
        title="Orion Backend",
        version="0.1.0",
        description="Bounded learning workflow API with an explicit deterministic mock runtime.",
    )
    app.state.orion_service = resolved_service
    app.state.orion_evaluation_dispatcher = _build_evaluation_dispatcher(resolved_settings)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=resolved_settings.cors_origin_list,
        allow_credentials=False,
        allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
        allow_headers=["Accept", "Content-Type", "Idempotency-Key", "X-Command-Id", "X-Orion-Session-Token"],
    )
    app.include_router(router)
    return app


def _build_evaluation_dispatcher(settings: Settings):
    if settings.enable_mock_data:
        return None
    function_name = settings.async_worker_function_name or os.getenv("AWS_LAMBDA_FUNCTION_NAME")
    if not function_name:
        return UnavailableEvaluationDispatcher(
            "ORION_ASYNC_WORKER_FUNCTION_NAME is required for live evaluation dispatch"
        )
    try:
        return LambdaEvaluationDispatcher(function_name, region=settings.bedrock_region)
    except (RuntimeError, ValueError) as error:
        return UnavailableEvaluationDispatcher(str(error))


def _build_service(settings: Settings) -> OrionService:
    if settings.enable_mock_data:
        return OrionService(
            settings=settings,
            repository=InMemorySnapshotRepository(),
            object_store_provider=settings.object_store_provider,
        )

    try:
        missing_values = {
            "DATABASE_URL": settings.database_url,
            "COCKROACH_MCP_URL": settings.cockroach_mcp_url,
            "COCKROACH_MCP_CLUSTER_ID": settings.cockroach_mcp_cluster_id,
            "COCKROACH_MCP_TOKEN": settings.cockroach_mcp_token,
            "ORION_SESSION_SIGNING_SECRET": settings.session_signing_secret,
        }
        if settings.inference_provider in {"bedrock", "bedrock-runtime"}:
            missing_values.update(
                {
                    "BEDROCK_REGION": settings.bedrock_region,
                    "BEDROCK_MODEL_ID": settings.bedrock_model_id,
                    "BEDROCK_EMBEDDING_MODEL_ID": settings.bedrock_embedding_model_id,
                    "BEDROCK_EMBEDDING_DIMENSIONS": settings.bedrock_embedding_dimensions,
                }
            )
        elif settings.inference_provider in {"openrouter", "openai-compatible"}:
            model_key_name = (
                "OPENROUTER_API_KEY"
                if settings.inference_provider == "openrouter"
                else "MODEL_API_KEY"
            )
            missing_values.update(
                {
                    "EMBEDDING_BASE_URL": settings.embedding_base_url,
                    "EMBEDDING_MODEL": settings.embedding_model,
                    "EMBEDDING_DIMENSIONS": settings.embedding_dimensions,
                    "MODEL_BASE_URL": settings.model_base_url,
                    model_key_name: settings.model_api_key,
                    "MODEL_NAME": settings.model_name,
                    "MODEL_FALLBACK_NAME": settings.model_fallback_name,
                }
            )
        else:  # pragma: no cover - guarded by Settings' Literal validation
            raise ConfigurationError(
                f"unsupported inference provider: {settings.inference_provider}"
            )
        missing = [name for name, value in missing_values.items() if not value]
        if missing:
            raise ConfigurationError("live runtime is missing: " + ", ".join(missing))
        assert settings.database_url is not None
        assert settings.cockroach_mcp_url is not None
        assert settings.cockroach_mcp_cluster_id is not None
        assert settings.cockroach_mcp_token is not None

        connection_factory = CockroachConnectionFactory(settings.database_url.get_secret_value())
        repository = CockroachSnapshotRepository(
            connection_factory,
            schema=settings.database_schema,
            embedding_dimensions=settings.active_embedding_dimensions,
        )
        vector_store = CockroachVectorMemoryStore(
            connection_factory,
            dimensions=settings.active_embedding_dimensions,
            schema=settings.database_schema,
        )
        if settings.inference_provider == "bedrock":
            gateway = BedrockMantleGateway(
                region=settings.bedrock_region,
                model_id=settings.bedrock_model_id,
                embedding_model_id=settings.bedrock_embedding_model_id,
                embedding_dimensions=settings.bedrock_embedding_dimensions,
                timeout_seconds=settings.model_timeout_seconds,
                aws_profile=settings.aws_profile,
            )
        elif settings.inference_provider == "bedrock-runtime":
            gateway = BedrockRuntimeGateway(
                region=settings.bedrock_region,
                model_id=settings.bedrock_model_id,
                embedding_model_id=settings.bedrock_embedding_model_id,
                embedding_dimensions=settings.bedrock_embedding_dimensions,
                timeout_seconds=settings.model_timeout_seconds,
                aws_profile=settings.aws_profile,
            )
        elif settings.inference_provider in {"openrouter", "openai-compatible"}:
            assert settings.model_api_key is not None
            assert settings.embedding_base_url is not None
            assert settings.embedding_model is not None
            assert settings.model_base_url is not None
            assert settings.model_name is not None
            gateway = OpenAICompatibleGateway(
                model_base_url=settings.model_base_url,
                model_api_key=settings.model_api_key.get_secret_value(),
                model_name=settings.model_name,
                model_fallback_name=settings.model_fallback_name if settings.inference_provider == "openrouter" else None,
                embedding_base_url=settings.embedding_base_url,
                embedding_api_key=settings.model_api_key.get_secret_value(),
                embedding_model=settings.embedding_model,
                embedding_dimensions=settings.active_embedding_dimensions,
                timeout_seconds=settings.model_timeout_seconds,
                fallback_timeout_seconds=settings.model_fallback_timeout_seconds,
                embedding_timeout_seconds=settings.embedding_timeout_seconds,
                provider=settings.inference_provider,
                region="global",
                max_input_chars=settings.model_max_input_chars,
                max_output_tokens=settings.model_max_output_tokens,
            )
        else:  # pragma: no cover - guarded by Settings' Literal validation
            raise ConfigurationError(
                f"unsupported inference provider: {settings.inference_provider}"
            )
        mcp_client = CockroachManagedMcpClient(
            settings.cockroach_mcp_url,
            settings.cockroach_mcp_token.get_secret_value(),
            cluster_id=settings.cockroach_mcp_cluster_id,
            database=settings.cockroach_mcp_database,
            schema=settings.database_schema,
            timeout_seconds=settings.mcp_timeout_seconds,
        )
        object_store = _build_live_object_store(settings)
        agent = LiveLearningAgent(
            gateway,
            mcp_client,
            embedding_dimensions=settings.active_embedding_dimensions,
        )
        return OrionService(
            settings=settings,
            repository=repository,
            agent=agent,
            object_store=object_store,
            vector_store=vector_store,
            mcp_client=mcp_client,
            object_store_provider=settings.object_store_provider,
        )
    except (ConfigurationError, InfrastructureError, ValueError) as error:
        # Live mode never falls back to the mock repository. The application
        # remains inspectable so /runtime can disclose the missing capability,
        # while data operations fail explicitly with HTTP 503.
        unavailable = _UnavailableLiveDependency(str(error))
        return OrionService(
            settings=settings,
            repository=unavailable,
            agent=unavailable,
            live_error=str(error),
            object_store_provider=settings.object_store_provider,
        )


def _build_live_object_store(settings: Settings):
    if not settings.s3_bucket:
        raise ConfigurationError("S3_BUCKET is required for live artifact storage")
    if settings.object_store_provider == "localstack":
        return LocalStackObjectStore(
            bucket=settings.s3_bucket,
            region=settings.s3_region,
            endpoint_url=settings.s3_endpoint_url or "http://localhost:4566",
            access_key_id=settings.s3_access_key_id.get_secret_value() if settings.s3_access_key_id else "test",
            secret_access_key=settings.s3_secret_access_key.get_secret_value() if settings.s3_secret_access_key else "test",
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
            endpoint_url=settings.s3_endpoint_url,
            access_key_id=None,
            secret_access_key=None,
            force_path_style=settings.s3_force_path_style,
        )
    raise ConfigurationError("OBJECT_STORE_PROVIDER must be localstack or s3 when mock data is disabled")


app = create_app()


def run() -> None:
    uvicorn.run("orion_backend.main:app", host="127.0.0.1", port=8000, reload=False)


if __name__ == "__main__":
    run()
