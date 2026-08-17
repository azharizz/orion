from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient

from orion_backend.application.service import OrionService
from orion_backend.config import Settings
from orion_backend.contracts.models import OperationStatus
from orion_backend.infrastructure.mock_repository import InMemorySnapshotRepository
from orion_backend.main import create_app
from orion_backend.ports import EvaluationJob


class RecordingDispatcher:
    def __init__(self) -> None:
        self.job_ids: list[str] = []

    def enqueue(self, job_id: str) -> None:
        self.job_ids.append(job_id)


def command(
    client: TestClient,
    session_id: str,
    token: str,
    command_id: str,
    command_type: str,
    payload: dict[str, object],
    expected: int | None = None,
):
    body: dict[str, object] = {
        "commandId": command_id,
        "type": command_type,
        "payload": payload,
    }
    if expected is not None:
        body["expectedSnapshotVersion"] = expected
    return client.post(
        f"/api/v1/sessions/{session_id}/commands",
        json=body,
        headers={"X-Orion-Session-Token": token},
    )


def test_live_teachback_returns_pending_then_pollable_completed_snapshot() -> None:
    settings = Settings(enable_mock_data=False, session_signing_secret="test-secret")
    service = OrionService(settings, repository=InMemorySnapshotRepository())
    app = create_app(settings=settings, service=service)
    dispatcher = RecordingDispatcher()
    app.state.orion_evaluation_dispatcher = dispatcher

    with TestClient(app) as client:
        grant = client.post("/api/v1/sessions").json()
        session_id = grant["sessionId"]
        token = grant["sessionToken"]
        initial = client.get(
            f"/api/v1/sessions/{session_id}/snapshot",
            headers={"X-Orion-Session-Token": token},
        ).json()

        proposed = command(
            client,
            session_id,
            token,
            "async-goal",
            "propose-learning-map",
            {
                "displayName": "Async learner",
                "topic": "Correlation and causation",
                "outcome": "explain why correlation is not proof",
                "audience": "a new learner",
                "background": "Two events can rise together in summer.",
            },
            initial["snapshotVersion"],
        ).json()
        assert proposed["operation"]["state"] == "pending"
        map_job_id = proposed["operation"]["jobId"]
        assert dispatcher.job_ids == [map_job_id]
        service.process_evaluation_job(map_job_id)
        proposed = client.get(
            f"/api/v1/sessions/{session_id}/evaluations/{map_job_id}",
            headers={"X-Orion-Session-Token": token},
        ).json()
        assert proposed["operation"]["state"] == "success"
        assert proposed["mapProposal"]["status"] == "pending"
        approved = command(
            client,
            session_id,
            token,
            "async-approve",
            "approve-learning-map",
            {
                "proposalId": proposed["mapProposal"]["proposalId"],
                "nodes": proposed["learningMap"]["nodes"],
            },
            proposed["snapshotVersion"],
        ).json()

        pending_response = command(
            client,
            session_id,
            token,
            "async-attempt",
            "submit-attempt",
            {
                "responseText": "They move together, but that does not prove that one causes the other.",
                "confidence": 3,
            },
            approved["snapshotVersion"],
        )
        assert pending_response.status_code == 200
        pending = pending_response.json()
        assert pending["operation"]["state"] == "pending"
        job_id = pending["operation"]["jobId"]
        assert pending["operation"]["pollAfterMs"] > 0
        assert pending.get("attempt") is None
        assert dispatcher.job_ids == [map_job_id, job_id]

        pending_poll = client.get(
            f"/api/v1/sessions/{session_id}/evaluations/{job_id}",
            headers={"X-Orion-Session-Token": token},
        )
        assert pending_poll.status_code == 200
        assert pending_poll.json()["operation"]["state"] == "pending"

        service.process_evaluation_job(job_id)
        completed_poll = client.get(
            f"/api/v1/sessions/{session_id}/evaluations/{job_id}",
            headers={"X-Orion-Session-Token": token},
        )
        assert completed_poll.status_code == 200
        completed = completed_poll.json()
        assert completed["operation"]["state"] == "success"
        assert completed["attempt"]["eventId"] == "attempt-001"
        assert completed["evaluationProposal"] is not None
        assert completed["snapshotVersion"] > pending["snapshotVersion"]

        # A duplicate worker delivery must not invoke the agent twice or alter
        # the completed projection.
        version = completed["snapshotVersion"]
        duplicate = service.process_evaluation_job(job_id)
        assert duplicate.snapshot_version == version


def test_missing_live_dispatcher_fails_pending_job_instead_of_polling_forever() -> None:
    settings = Settings(enable_mock_data=False, session_signing_secret="test-secret")
    service = OrionService(settings, repository=InMemorySnapshotRepository())
    app = create_app(settings=settings, service=service)
    dispatcher = RecordingDispatcher()
    app.state.orion_evaluation_dispatcher = dispatcher

    with TestClient(app) as client:
        grant = client.post("/api/v1/sessions").json()
        session_id = grant["sessionId"]
        token = grant["sessionToken"]
        initial = client.get(
            f"/api/v1/sessions/{session_id}/snapshot",
            headers={"X-Orion-Session-Token": token},
        ).json()
        proposed = command(
            client,
            session_id,
            token,
            "no-dispatch-goal",
            "propose-learning-map",
            {
                "displayName": "No dispatcher learner",
                "topic": "Correlation and causation",
                "outcome": "explain why correlation is not proof",
                "audience": "a new learner",
            },
            initial["snapshotVersion"],
        ).json()
        map_job_id = proposed["operation"]["jobId"]
        service.process_evaluation_job(map_job_id)
        proposed = client.get(
            f"/api/v1/sessions/{session_id}/evaluations/{map_job_id}",
            headers={"X-Orion-Session-Token": token},
        ).json()
        approved = command(
            client,
            session_id,
            token,
            "no-dispatch-approve",
            "approve-learning-map",
            {
                "proposalId": proposed["mapProposal"]["proposalId"],
                "nodes": proposed["learningMap"]["nodes"],
            },
            proposed["snapshotVersion"],
        ).json()
        app.state.orion_evaluation_dispatcher = None
        response = command(
            client,
            session_id,
            token,
            "no-dispatch-attempt",
            "submit-attempt",
            {
                "responseText": "They can rise together without one causing the other.",
                "confidence": 2,
            },
            approved["snapshotVersion"],
        )
        assert response.status_code == 200
        assert response.json()["operation"]["state"] == "error"
        assert "queued" in response.json()["operation"]["detail"]


def test_stale_running_job_becomes_retryable_error_on_poll() -> None:
    settings = Settings(
        enable_mock_data=True,
        evaluation_job_timeout_seconds=1,
    )
    repository = InMemorySnapshotRepository()
    service = OrionService(settings, repository=repository)
    app = create_app(settings=settings, service=service)
    session_id = "stale-evaluation-session"
    current = service.get_snapshot(session_id)
    job_id = "evaluation-job-stale"
    job = EvaluationJob(
        job_id=job_id,
        session_id=session_id,
        learner_id=current.learner_id,
        idempotency_key="stale-evaluation-key",
        command_id="stale-evaluation-command",
        command_fingerprint="stale-evaluation-fingerprint",
        expected_snapshot_version=current.snapshot_version,
        command_payload={"responseText": "A complete explanation.", "confidence": 3},
    )
    pending = current.model_copy(
        update={
            "operation": OperationStatus(
                state="pending",
                label="Evaluating teach-back",
                detail="Waiting for the worker.",
                job_id=job_id,
                poll_after_ms=1_000,
            )
        },
        deep=True,
    )
    repository.save_and_store_command(
        session_id,
        job.idempotency_key,
        job.command_fingerprint,
        job.command_id,
        pending,
        current.snapshot_version,
        evaluation_job=job,
    )
    claimed = repository.claim_evaluation_job(job_id)
    assert claimed is not None
    repository._evaluation_jobs[job_id] = replace(
        claimed,
        updated_at=datetime.now(UTC) - timedelta(seconds=5),
    )

    with TestClient(app) as client:
        response = client.get(
            f"/api/v1/sessions/{session_id}/evaluations/{job_id}",
        )

    assert response.status_code == 200
    body = response.json()
    assert body["operation"]["state"] == "error"
    assert body["operation"]["recoverable"] is True
    assert "too long" in body["operation"]["detail"]
    assert repository.get_evaluation_job(job_id).status == "failed"
