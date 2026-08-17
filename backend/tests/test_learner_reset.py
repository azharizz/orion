from __future__ import annotations

from contextlib import contextmanager
from copy import deepcopy
from dataclasses import dataclass, field

import pytest
from fastapi.testclient import TestClient

from orion_backend.application.service import OrionService
from orion_backend.config import Settings
from orion_backend.errors import InfrastructureError, InfrastructureUnavailableError
from orion_backend.infrastructure.cockroach.snapshot_repository import CockroachSnapshotRepository
from orion_backend.infrastructure.mock_repository import InMemorySnapshotRepository
from orion_backend.main import create_app


@dataclass
class FakeDatabase:
    snapshots: dict[str, str]
    artifacts: dict[str, list[tuple[str, str]]]
    idempotency_rows: dict[str, list[dict[str, object]]] = field(default_factory=dict)
    artifact_statuses: dict[tuple[str, str, str], str] = field(default_factory=dict)
    events: list[tuple[str, object]] = field(default_factory=list)
    reset_markers: list[dict[str, object]] = field(default_factory=list)
    fail_on_statement: str | None = None
    committed: int = 0
    rolled_back: int = 0


class FakeCursor:
    def __init__(self, database: FakeDatabase) -> None:
        self.database = database
        self._rows: list[tuple[object, ...]] = []

    def __enter__(self) -> FakeCursor:
        return self

    def __exit__(self, *_args: object) -> None:
        return None

    def execute(self, statement: str, params: dict[str, object] | None = None) -> None:
        compact = " ".join(statement.split())
        values = dict(params or {})
        self.database.events.append(("sql", compact))
        if self.database.fail_on_statement and compact.startswith(self.database.fail_on_statement):
            raise RuntimeError("simulated SQL failure")
        if compact.startswith("SELECT learner_id"):
            session_id = str(values["session_id"])
            self._rows = [(self.database.snapshots[session_id],)] if session_id in self.database.snapshots else []
        elif compact.startswith("SELECT DISTINCT object_key"):
            self._rows = [tuple(item) for item in self.database.artifacts.get(str(values["learner_id"]), [])]
        elif compact.startswith("UPDATE orion.artifact_manifest"):
            learner_id = str(values["learner_id"])
            status = "DELETE_FAILED" if "'DELETE_FAILED'" in compact else "DELETING"
            for key, version_id in self.database.artifacts.get(learner_id, []):
                self.database.artifact_statuses[(learner_id, key, version_id)] = status
            self._rows = []
        elif compact.startswith("DELETE FROM orion.idempotency_key"):
            partition_key = "session_id" if "%(session_id)s" in compact else "learner_id"
            self.database.idempotency_rows.pop(str(values[partition_key]), None)
            self._rows = []
        elif compact.startswith("DELETE FROM orion.artifact_manifest"):
            learner_id = str(values["learner_id"])
            self.database.artifacts.pop(learner_id, None)
            self.database.artifact_statuses = {
                key: status
                for key, status in self.database.artifact_statuses.items()
                if key[0] != learner_id
            }
            self._rows = []
        elif compact.startswith("DELETE FROM orion.session_snapshot"):
            self.database.snapshots.pop(str(values["session_id"]), None)
            self._rows = []
        elif compact.startswith("INSERT INTO orion.reset_audit"):
            self.database.reset_markers.append(values)
            self._rows = []
        else:
            self._rows = []

    def fetchone(self) -> tuple[object, ...] | None:
        return self._rows[0] if self._rows else None

    def fetchall(self) -> list[tuple[object, ...]]:
        return list(self._rows)


class FakeConnection:
    def __init__(self, database: FakeDatabase) -> None:
        self.database = database
        self.cursor_instance = FakeCursor(database)
        self._before: tuple[dict[str, str], dict[str, list[tuple[str, str]]], dict[str, list[dict[str, object]]], dict[tuple[str, str, str], str], list[dict[str, object]]] | None = None

    def __enter__(self) -> FakeConnection:
        self._before = (
            deepcopy(self.database.snapshots),
            deepcopy(self.database.artifacts),
            deepcopy(self.database.idempotency_rows),
            deepcopy(self.database.artifact_statuses),
            deepcopy(self.database.reset_markers),
        )
        return self

    def __exit__(self, exc_type: object, *_args: object) -> None:
        if exc_type is None:
            self.database.committed += 1
        else:
            assert self._before is not None
            (
                self.database.snapshots,
                self.database.artifacts,
                self.database.idempotency_rows,
                self.database.artifact_statuses,
                self.database.reset_markers,
            ) = self._before
            self.database.rolled_back += 1

    def cursor(self) -> FakeCursor:
        return self.cursor_instance


class FakeConnectionFactory:
    def __init__(self, database: FakeDatabase) -> None:
        self.database = database

    @contextmanager
    def connection(self):
        with FakeConnection(self.database) as connection:
            yield connection


@dataclass
class RecordingObjectStore:
    deleted: list[tuple[str, str]] = field(default_factory=list)
    events: list[tuple[str, object]] = field(default_factory=list)
    fail_on: int | None = None

    def delete_artifact(self, key: str, *, version_id: str) -> None:
        self.events.append(("s3", (key, version_id)))
        if self.fail_on is not None and len(self.deleted) + 1 == self.fail_on:
            raise InfrastructureUnavailableError("S3 unavailable")
        self.deleted.append((key, version_id))


def _repository(database: FakeDatabase) -> CockroachSnapshotRepository:
    return CockroachSnapshotRepository(FakeConnectionFactory(database), schema="orion")


def test_reset_deletes_exact_versions_before_relational_rows_and_keeps_marker_anonymous() -> None:
    database = FakeDatabase(
        snapshots={"session-a": "learner-a", "session-b": "learner-b"},
        artifacts={
            "learner-a": [("passports/learner-a/attempt-1.json", "v1")],
            "learner-b": [("passports/learner-b/attempt-1.json", "v2")],
        },
    )
    store = RecordingObjectStore(events=database.events)

    result = _repository(database).erase_session("session-a", object_store=store)

    assert result.deleted_artifact_count == 1
    assert store.deleted == [("passports/learner-a/attempt-1.json", "v1")]
    assert database.snapshots == {"session-b": "learner-b"}
    first_delete = next(
        index
        for index, event in enumerate(database.events)
        if event[0] == "sql" and str(event[1]).startswith("DELETE FROM")
    )
    last_s3 = max(index for index, event in enumerate(database.events) if event[0] == "s3")
    assert last_s3 < first_delete
    assert database.reset_markers
    marker = database.reset_markers[0]
    assert set(marker) == {"reset_id", "deleted_artifact_count"}
    assert "session_id" not in marker
    assert "learner_id" not in marker

    delete_sql = [str(event[1]) for event in database.events if event[0] == "sql" and str(event[1]).startswith("DELETE FROM")]
    assert delete_sql.index(next(item for item in delete_sql if item.startswith("DELETE FROM orion.intervention"))) < delete_sql.index(next(item for item in delete_sql if item.startswith("DELETE FROM orion.learning_gap")))
    assert delete_sql.index(next(item for item in delete_sql if item.startswith("DELETE FROM orion.learning_map_relationship"))) < delete_sql.index(next(item for item in delete_sql if item.startswith("DELETE FROM orion.learning_map_node")))
    assert delete_sql.index(next(item for item in delete_sql if item.startswith("DELETE FROM orion.learning_map_node"))) < delete_sql.index(next(item for item in delete_sql if item.startswith("DELETE FROM orion.learning_map_revision")))


def test_reset_s3_failure_leaves_retry_marker_before_any_relational_delete() -> None:
    database = FakeDatabase(
        snapshots={"session-a": "learner-a"},
        artifacts={"learner-a": [("passports/a.json", "v1"), ("passports/a.json", "v2")]},
    )
    store = RecordingObjectStore(events=database.events, fail_on=2)

    with pytest.raises(InfrastructureError, match="versioned artifact deletion failed"):
        _repository(database).erase_session("session-a", object_store=store)

    assert database.rolled_back == 0
    assert database.committed == 2
    assert database.snapshots == {"session-a": "learner-a"}
    assert database.reset_markers == []
    assert set(database.artifact_statuses.values()) == {"DELETE_FAILED"}
    assert not any(
        event[0] == "sql" and str(event[1]).startswith("DELETE FROM")
        for event in database.events
    )


def test_reset_deletes_idempotency_rows_by_session_partition_with_learner_payload() -> None:
    database = FakeDatabase(
        snapshots={"session-a": "learner-a", "session-b": "learner-b"},
        artifacts={},
        idempotency_rows={
            "session-a": [{"learnerName": "Ada", "response": "private learner answer"}],
            "session-b": [{"learnerName": "Grace", "response": "keep this"}],
        },
    )

    _repository(database).erase_session("session-a", object_store=None)

    assert "session-a" not in database.idempotency_rows
    assert database.idempotency_rows["session-b"] == [
        {"learnerName": "Grace", "response": "keep this"}
    ]


def test_reset_sql_failure_after_s3_delete_leaves_recoverable_marker_and_retries() -> None:
    database = FakeDatabase(
        snapshots={"session-a": "learner-a"},
        artifacts={"learner-a": [("passports/a.json", "v1")]},
        idempotency_rows={
            "session-a": [{"learnerName": "Ada", "response": "private learner answer"}]
        },
        fail_on_statement="DELETE FROM orion.learning_event",
    )
    store = RecordingObjectStore(events=database.events)
    repository = _repository(database)

    with pytest.raises(InfrastructureError, match="relational deletion was rolled back"):
        repository.erase_session("session-a", object_store=store)

    assert store.deleted == [("passports/a.json", "v1")]
    assert database.snapshots == {"session-a": "learner-a"}
    assert database.artifacts == {"learner-a": [("passports/a.json", "v1")]}
    assert database.idempotency_rows["session-a"][0]["learnerName"] == "Ada"
    assert database.artifact_statuses == {("learner-a", "passports/a.json", "v1"): "DELETING"}
    assert database.reset_markers == []
    assert database.committed == 1
    assert database.rolled_back == 1

    database.fail_on_statement = None
    result = repository.erase_session("session-a", object_store=store)

    assert result.deleted_artifact_count == 1
    assert database.snapshots == {}
    assert database.artifacts == {}
    assert database.idempotency_rows == {}
    assert database.artifact_statuses == {}
    assert database.reset_markers[0]["deleted_artifact_count"] == 1


def test_reset_is_session_isolated_and_repeat_is_idempotent() -> None:
    database = FakeDatabase(
        snapshots={"session-a": "learner-a", "session-b": "learner-b"},
        artifacts={
            "learner-a": [("passports/a.json", "v1")],
            "learner-b": [("passports/b.json", "v2")],
        },
    )
    store = RecordingObjectStore(events=database.events)
    repository = _repository(database)

    first = repository.erase_session("session-a", object_store=store)
    second = repository.erase_session("session-a", object_store=store)

    assert first.deleted_artifact_count == 1
    assert second.deleted_artifact_count == 0
    assert store.deleted == [("passports/a.json", "v1")]
    assert database.snapshots == {"session-b": "learner-b"}
    assert database.reset_markers == [{"reset_id": database.reset_markers[0]["reset_id"], "deleted_artifact_count": 1}]
    assert not any("learner-b" in repr(event) for event in database.events if event[0] == "s3")


def test_delete_route_requires_signed_session_and_returns_public_shape() -> None:
    settings = Settings(enable_mock_data=False, session_signing_secret="test-secret")
    repository = InMemorySnapshotRepository()
    service = OrionService(settings, repository=repository)
    client = TestClient(create_app(settings=settings, service=service))

    grant = client.post("/api/v1/sessions").json()
    session_id = grant["sessionId"]
    token = grant["sessionToken"]
    client.get(
        f"/api/v1/sessions/{session_id}/snapshot",
        headers={"X-Orion-Session-Token": token},
    )

    assert client.delete(f"/api/v1/sessions/{session_id}").status_code == 401
    response = client.delete(
        f"/api/v1/sessions/{session_id}",
        headers={"X-Orion-Session-Token": token},
    )
    assert response.status_code == 200
    assert response.json() == {
        "status": "erased",
        "nextSessionRequired": True,
        "deletedArtifactCount": 0,
    }
    assert repository.get(session_id) is None

    retry = client.delete(
        f"/api/v1/sessions/{session_id}",
        headers={"X-Orion-Session-Token": token},
    )
    assert retry.status_code == 200
    assert retry.json()["deletedArtifactCount"] == 0


def test_delete_route_cors_allows_delete() -> None:
    client = TestClient(create_app(settings=Settings(enable_mock_data=True)))

    response = client.options(
        "/api/v1/sessions/orion-local-session",
        headers={
            "Origin": "http://localhost:4173",
            "Access-Control-Request-Method": "DELETE",
            "Access-Control-Request-Headers": "X-Orion-Session-Token",
        },
    )

    assert response.status_code == 200
    assert "DELETE" in response.headers["access-control-allow-methods"]


def test_mock_delete_clears_local_snapshot_without_simulated_s3_dependency() -> None:
    client = TestClient(create_app(settings=Settings(enable_mock_data=True)))
    session_id = "mock-reset-session"
    initial = client.get(f"/api/v1/sessions/{session_id}/snapshot").json()

    proposed = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        json={
            "commandId": "goal-1",
            "expectedSnapshotVersion": initial["snapshotVersion"],
            "type": "propose-learning-map",
            "payload": {
                "displayName": "Reset learner",
                "topic": "Testing",
                "outcome": "explain a test",
                "audience": "a peer",
            },
        },
    ).json()
    approved = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        json={
            "commandId": "approve-1",
            "expectedSnapshotVersion": proposed["snapshotVersion"],
            "type": "approve-learning-map",
            "payload": {
                "proposalId": proposed["mapProposal"]["proposalId"],
                "nodes": proposed["learningMap"]["nodes"],
            },
        },
    ).json()
    attempted = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        json={
            "commandId": "attempt-1",
            "expectedSnapshotVersion": approved["snapshotVersion"],
            "type": "submit-attempt",
            "payload": {"responseText": "A test needs a clear assertion and evidence.", "confidence": 3},
        },
    ).json()
    selected = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        json={
            "commandId": "select-hypothesis-1",
            "expectedSnapshotVersion": attempted["snapshotVersion"],
            "type": "select-hypothesis",
            "payload": {"candidateId": attempted["evaluationProposal"]["gapProposals"][0]["candidateId"]},
        },
    ).json()
    confirmed = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        json={
            "commandId": "gap-1",
            "expectedSnapshotVersion": selected["snapshotVersion"],
            "type": "decide-gap",
            "payload": {"decision": "accept"},
        },
    ).json()
    assert confirmed["passport"]["manifest"]["storageLabel"] == "S3 artifact layer (simulated)"

    response = client.delete(f"/api/v1/sessions/{session_id}")

    assert response.status_code == 200
    assert response.json()["status"] == "erased"
    assert client.get(f"/api/v1/sessions/{session_id}/snapshot").json()["learningMap"]["status"] == "none"
