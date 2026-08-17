from __future__ import annotations

from fastapi.testclient import TestClient


def test_same_command_is_replayed_without_a_second_write(client: TestClient) -> None:
    session_id = "idempotent-session"
    first = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        headers={"Idempotency-Key": "same-key"},
        json={
            "commandId": "command-1",
            "type": "propose-learning-map",
            "payload": {"displayName": "Test learner", "topic": "Statistics", "outcome": "explain a pattern", "audience": "a peer"},
        },
    )
    second = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        headers={"Idempotency-Key": "same-key"},
        json={
            "commandId": "command-1-retried",
            "type": "propose-learning-map",
            "payload": {"displayName": "Test learner", "topic": "Statistics", "outcome": "explain a pattern", "audience": "a peer"},
        },
    )

    assert first.status_code == 200
    assert second.status_code == 200
    assert second.json() == first.json()


def test_reusing_key_for_another_command_is_conflict(client: TestClient) -> None:
    session_id = "idempotency-conflict-session"
    first = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        headers={"Idempotency-Key": "same-key"},
        json={"commandId": "command-1", "type": "restart", "payload": {}},
    )
    second = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        headers={"Idempotency-Key": "same-key"},
        json={"commandId": "command-2", "type": "forget-gap", "payload": {}},
    )

    assert first.status_code == 200
    assert second.status_code == 409


def test_stale_snapshot_version_is_conflict(client: TestClient) -> None:
    session_id = "version-conflict-session"
    first = client.get(f"/api/v1/sessions/{session_id}/snapshot").json()
    command = {
        "commandId": "versioned-1",
        "expectedSnapshotVersion": first["snapshotVersion"],
        "type": "restart",
        "payload": {},
    }
    assert client.post(f"/api/v1/sessions/{session_id}/commands", json=command).status_code == 200
    stale_command = {**command, "commandId": "versioned-2"}
    stale = client.post(f"/api/v1/sessions/{session_id}/commands", json=stale_command)

    assert stale.status_code == 409
