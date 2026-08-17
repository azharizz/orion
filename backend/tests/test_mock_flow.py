from __future__ import annotations

from fastapi.testclient import TestClient

from orion_backend.contracts.models import Snapshot


def post_command(client: TestClient, session_id: str, command_id: str, command_type: str, payload: dict, expected: int | None = None):
    body = {"commandId": command_id, "type": command_type, "payload": payload}
    if expected is not None:
        body["expectedSnapshotVersion"] = expected
    return client.post(f"/api/v1/sessions/{session_id}/commands", json=body)


def test_goal_approval_teachback_confirmation_restart_and_forget(client: TestClient) -> None:
    session_id = "flow-session"
    initial = client.get(f"/api/v1/sessions/{session_id}/snapshot").json()

    proposed_response = post_command(
        client,
        session_id,
        "goal-1",
        "propose-learning-map",
        {
            "displayName": "Test learner",
            "topic": "Correlation and causation",
            "outcome": "explain why correlation is not proof",
            "audience": "a new learner",
            "background": "Two events can rise together in summer.",
        },
        initial["snapshotVersion"],
    )
    assert proposed_response.status_code == 200
    proposed = proposed_response.json()
    assert proposed["learnerProfile"] == {"displayName": "Test learner"}
    assert proposed["learningGoal"]["displayName"] == "Test learner"
    assert len(proposed["learningMap"]["nodes"]) == 6
    assert proposed["mapProposal"]["status"] == "pending"
    assert all(node["status"] == "proposed" for node in proposed["learningMap"]["nodes"])

    proposal_id = proposed["mapProposal"]["proposalId"]
    approved_response = post_command(
        client,
        session_id,
        "approve-1",
        "approve-learning-map",
        {"proposalId": proposal_id, "nodes": proposed["learningMap"]["nodes"]},
        proposed["snapshotVersion"],
    )
    assert approved_response.status_code == 200
    approved = approved_response.json()
    assert approved["learningMap"]["status"] == "approved"
    assert all(node["status"] == "approved" for node in approved["learningMap"]["nodes"])
    assert all(edge["status"] == "approved" for edge in approved["learningMap"]["edges"])

    teachback_response = post_command(
        client,
        session_id,
        "attempt-1",
        "submit-attempt",
        {
            "responseText": "They are correlated, but correlation does not prove causation. I am not sure what explains both.",
            "confidence": 3,
        },
        approved["snapshotVersion"],
    )
    assert teachback_response.status_code == 200
    teachback = teachback_response.json()
    assert teachback["memoryState"] == "hypothesis"
    assert "activeGap" not in teachback
    candidates = teachback["evaluationProposal"]["gapProposals"]
    assert len(candidates) == 2
    assert teachback["evaluationProposal"]["metadata"]["approvalState"] == "pending"

    selected_response = post_command(
        client,
        session_id,
        "hypothesis-select-1",
        "select-hypothesis",
        {"candidateId": candidates[0]["candidateId"]},
        teachback["snapshotVersion"],
    )
    assert selected_response.status_code == 200
    selected = selected_response.json()
    assert selected["activeGap"]["status"] == "HYPOTHESIS"
    assert selected["activeGap"]["searchable"] is False
    assert selected["evaluationProposal"]["selectedCandidateId"] == candidates[0]["candidateId"]

    confirmed_response = post_command(
        client,
        session_id,
        "gap-1",
        "decide-gap",
        {"decision": "accept"},
        selected["snapshotVersion"],
    )
    assert confirmed_response.status_code == 200
    confirmed = confirmed_response.json()
    assert confirmed["memoryState"] == "confirmed"
    assert confirmed["activeGap"]["status"] == "CONFIRMED"
    assert confirmed["activeGap"]["searchable"] is True
    assert confirmed["passport"]["manifest"]["storageLabel"] == "S3 artifact layer (simulated)"

    restarted_response = post_command(client, session_id, "restart-1", "restart", {}, confirmed["snapshotVersion"])
    assert restarted_response.status_code == 200
    restarted = restarted_response.json()
    assert restarted["currentMission"]["missionId"] != restarted["defaultMission"]["missionId"]
    assert restarted["memoryTrace"]["source"] == "local-mock"
    assert restarted["memoryTrace"]["toolCalls"][0]["status"] == "simulated"

    forgotten_response = post_command(client, session_id, "forget-1", "forget-gap", {}, restarted["snapshotVersion"])
    assert forgotten_response.status_code == 200
    forgotten = forgotten_response.json()
    assert forgotten["memoryState"] == "forgotten"
    assert forgotten["activeGap"]["status"] == "FORGOTTEN"
    assert forgotten["activeGap"]["searchable"] is False
    assert forgotten["currentMission"]["missionId"] == forgotten["defaultMission"]["missionId"]

    counterfactual = client.get(f"/api/v1/sessions/{session_id}/counterfactual")
    assert counterfactual.status_code == 200
    assert counterfactual.json()["projectionRebuilt"] is True
    assert "memoryReason" not in counterfactual.json()["memoryDeleted"]
    assert "sourceEventId" not in counterfactual.json()["memoryDeleted"]


def test_pending_recommendation_cannot_become_active_without_approval(client: TestClient) -> None:
    session_id = "recommendation-session"
    initial = client.get(f"/api/v1/sessions/{session_id}/snapshot").json()
    proposed = post_command(
        client,
        session_id,
        "goal-1",
        "propose-learning-map",
        {"displayName": "Test learner", "topic": "Testing", "outcome": "explain a test", "audience": "a peer"},
        initial["snapshotVersion"],
    ).json()
    approved = post_command(
        client,
        session_id,
        "approve-1",
        "approve-learning-map",
        {"proposalId": proposed["mapProposal"]["proposalId"], "nodes": proposed["learningMap"]["nodes"]},
        proposed["snapshotVersion"],
    ).json()

    teachback = post_command(
        client,
        session_id,
        "attempt-1",
        "submit-attempt",
        {"responseText": "A short explanation with an example, but I still need another practice step.", "confidence": 2},
        approved["snapshotVersion"],
    ).json()

    pending_response = post_command(
        client,
        session_id,
        "recommend-1",
        "request-node-proposals",
        {"reason": "I still feel unsure"},
        teachback["snapshotVersion"],
    )
    pending = pending_response.json()
    assert pending_response.status_code == 200
    assert pending["nodeProposals"][0]["node"]["status"] == "pending"
    assert pending["nodeProposals"][0]["metadata"]["approvalState"] == "pending"
    assert len(pending["learningMap"]["nodes"]) == len(approved["learningMap"]["nodes"])

    approved_node = post_command(
        client,
        session_id,
        "approve-recommendation-1",
        "approve-node-proposal",
        {"proposalId": pending["nodeProposals"][0]["proposalId"]},
        pending["snapshotVersion"],
    ).json()
    assert any(node["status"] == "approved" and node["id"].startswith("pending-practice") for node in approved_node["learningMap"]["nodes"])


def test_invalid_goal_payload_is_rejected(client: TestClient) -> None:
    response = post_command(client, "invalid-session", "bad-1", "propose-learning-map", {"topic": ""})

    assert response.status_code == 422


def test_goal_command_requires_learner_name_before_map_generation(client: TestClient) -> None:
    session_id = "missing-name-session"
    initial = client.get(f"/api/v1/sessions/{session_id}/snapshot").json()
    response = post_command(
        client,
        session_id,
        "missing-name-goal",
        "propose-learning-map",
        {"topic": "Testing", "outcome": "explain a test", "audience": "a peer"},
        initial["snapshotVersion"],
    )

    assert response.status_code == 200
    body = response.json()
    assert body["operation"]["label"] == "Complete your learner profile"
    assert body.get("learnerProfile") is None


def test_accepted_teachback_has_score_but_no_practice_gap_or_extra_star(client: TestClient) -> None:
    session_id = "accepted-teachback-session"
    initial = client.get(f"/api/v1/sessions/{session_id}/snapshot").json()
    proposed = post_command(
        client,
        session_id,
        "accepted-goal",
        "propose-learning-map",
        {"displayName": "Clear learner", "topic": "Testing", "outcome": "explain a test", "audience": "a peer"},
        initial["snapshotVersion"],
    ).json()
    approved = post_command(
        client,
        session_id,
        "accepted-approve",
        "approve-learning-map",
        {"proposalId": proposed["mapProposal"]["proposalId"], "nodes": proposed["learningMap"]["nodes"]},
        proposed["snapshotVersion"],
    ).json()

    response = post_command(
        client,
        session_id,
        "accepted-attempt",
        "submit-attempt",
        {"responseText": "Testing uses an example because evidence can compare results and explain a test.", "confidence": 4},
        approved["snapshotVersion"],
    )

    assert response.status_code == 200
    body = response.json()
    assert body["memoryState"] == "none"
    assert "activeGap" not in body
    assert "gapProposal" not in body["attempt"]
    assert body["evaluationProposal"]["evaluationResult"]["status"] == "accepted"
    assert body["evaluationProposal"]["evaluationResult"]["scorePercent"] == 100
    assert "nextMove" in body["evaluationProposal"]["evaluationResult"]
    assert body["evaluationProposal"]["evaluationResult"]["nextMove"] is None
    Snapshot.model_validate(body)
    assert "No practice gap" in body["operation"]["detail"]
