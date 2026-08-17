from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from orion_backend.config import Settings
from orion_backend.errors import ConfigurationError
from orion_backend.main import create_app


def test_runtime_is_redacted_and_explicitly_mocked() -> None:
    settings = Settings(
        enable_mock_data=True,
        database_url="postgresql://server-only:do-not-return@db.invalid/orion",
        model_api_key="do-not-return",
        s3_secret_access_key="do-not-return",
    )
    client = TestClient(create_app(settings=settings))

    response = client.get("/api/v1/runtime")

    assert response.status_code == 200
    assert response.json() == {
        "dataMode": "mock",
        "agentMode": "mock",
        "databaseMode": "mock",
        "vectorMode": "simulated",
        "mcpMode": "simulated",
        "artifactMode": "mock",
    }
    body = response.text
    assert "server-only" not in body
    assert "do-not-return" not in body
    assert "databaseUrl" not in body
    assert "modelApiKey" not in body


def test_snapshot_is_created_from_backend_mock(client: TestClient) -> None:
    response = client.get("/api/v1/sessions/test-session/snapshot")

    assert response.status_code == 200
    body = response.json()
    assert body["sessionId"] == "test-session"
    assert body["mode"]["source"] == "backend"
    assert body["mode"]["mode"] == "mock"
    assert body["learningMap"]["status"] == "none"
    assert body["learningMap"]["nodes"] == []
    assert body["memoryTrace"]["source"] == "none"
    assert "mapProposal" not in body


def test_live_runtime_does_not_claim_unconfigured_provider_is_ready(monkeypatch) -> None:
    for key in (
        "DATABASE_URL",
        "EMBEDDING_BASE_URL",
        "EMBEDDING_MODEL",
        "EMBEDDING_DIMENSIONS",
        "MODEL_BASE_URL",
        "MODEL_API_KEY",
        "MODEL_NAME",
        "COCKROACH_MCP_URL",
        "COCKROACH_MCP_TOKEN",
        "S3_BUCKET",
    ):
        monkeypatch.delenv(key, raising=False)
    settings = Settings(enable_mock_data=False, object_store_provider="s3")
    client = TestClient(create_app(settings=settings))

    runtime = client.get("/api/v1/runtime")
    snapshot = client.get("/api/v1/sessions/live-session/snapshot")

    assert runtime.status_code == 200
    assert runtime.json()["dataMode"] == "live"
    assert runtime.json()["databaseMode"] == "unavailable"
    assert runtime.json()["agentMode"] == "unavailable"
    assert snapshot.status_code == 503


def test_healthz_is_liveness_and_readyz_rejects_unconfigured_live_runtime() -> None:
    settings = Settings(enable_mock_data=False, object_store_provider="s3")
    client = TestClient(create_app(settings=settings))

    health = client.get("/healthz")
    ready = client.get("/readyz")

    assert health.status_code == 200
    assert health.json() == {"status": "ok", "service": "orion-backend"}
    assert ready.status_code == 503
    assert ready.json() == {"detail": "orion backend provider configuration is not ready"}


def test_explicit_runtime_mode_is_authoritative_and_replay_is_client_only() -> None:
    assert Settings(orion_runtime_mode="live").enable_mock_data is False
    assert Settings(orion_runtime_mode="mock", enable_mock_data=False).enable_mock_data is True
    with pytest.raises(ConfigurationError, match="client-only"):
        Settings(orion_runtime_mode="replay")
