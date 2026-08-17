from __future__ import annotations

from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient

from orion_backend.api.session_auth import issue_session, verify_session
from orion_backend.application.service import OrionService
from orion_backend.config import Settings
from orion_backend.infrastructure.mock_repository import InMemorySnapshotRepository
from orion_backend.main import create_app


def test_orion_prefixed_runtime_environment_is_consumed(monkeypatch) -> None:
    monkeypatch.delenv("SESSION_SIGNING_SECRET", raising=False)
    monkeypatch.delenv("RUNTIME_MODE", raising=False)
    monkeypatch.setenv("ORION_RUNTIME_MODE", "live")
    monkeypatch.setenv("ORION_SESSION_SIGNING_SECRET", "prefixed-secret")

    settings = Settings()

    assert settings.orion_runtime_mode == "live"
    assert settings.session_signing_secret is not None
    assert settings.session_signing_secret.get_secret_value() == "prefixed-secret"


def test_signed_grant_binds_to_session_and_expires() -> None:
    now = datetime(2026, 1, 1, tzinfo=UTC)
    grant = issue_session("test-secret", ttl_seconds=60, now=now)

    assert verify_session("test-secret", grant.session_id, grant.session_token, now=now)
    assert not verify_session("test-secret", "different-session", grant.session_token, now=now)
    assert not verify_session("wrong-secret", grant.session_id, grant.session_token, now=now)
    assert not verify_session("test-secret", grant.session_id, grant.session_token, now=now + timedelta(seconds=60))


def test_live_routes_reject_missing_forged_and_cross_session_tokens() -> None:
    settings = Settings(
        enable_mock_data=False,
        inference_provider="bedrock-runtime",
        session_signing_secret="test-secret",
    )
    service = OrionService(settings, repository=InMemorySnapshotRepository())
    client = TestClient(create_app(settings=settings, service=service))

    issued = client.post("/api/v1/sessions")
    assert issued.status_code == 200
    grant = issued.json()
    session_id = grant["sessionId"]
    token = grant["sessionToken"]

    assert client.get(f"/api/v1/sessions/{session_id}/snapshot").status_code == 401
    assert client.get(
        f"/api/v1/sessions/{session_id}/snapshot",
        headers={"X-Orion-Session-Token": token},
    ).status_code == 200
    assert client.get(
        f"/api/v1/sessions/{session_id}/snapshot",
        headers={"X-Orion-Session-Token": token + "forged"},
    ).status_code == 401
    assert client.get(
        "/api/v1/sessions/another-session/snapshot",
        headers={"X-Orion-Session-Token": token},
    ).status_code == 401

    second = client.post("/api/v1/sessions").json()
    first_snapshot = client.get(
        f"/api/v1/sessions/{session_id}/snapshot",
        headers={"X-Orion-Session-Token": token},
    ).json()
    second_snapshot = client.get(
        f"/api/v1/sessions/{second['sessionId']}/snapshot",
        headers={"X-Orion-Session-Token": second["sessionToken"]},
    ).json()
    assert first_snapshot["learnerId"] != second_snapshot["learnerId"]


def test_mock_routes_do_not_require_signed_authentication() -> None:
    settings = Settings(enable_mock_data=True)
    client = TestClient(create_app(settings=settings))

    response = client.get("/api/v1/sessions/local-session/snapshot")

    assert response.status_code == 200
