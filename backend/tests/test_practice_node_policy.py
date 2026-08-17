from __future__ import annotations

from fastapi.testclient import TestClient

from orion_backend.agent.mock_agent import MockLearningAgent
from orion_backend.agent.ports import LearningAgentContext
from orion_backend.application.practice_node_policy import (
    HIGH_SCORE_THRESHOLD,
    MAX_APPROVED_PRACTICE_NODES,
    approved_practice_node_count,
    bound_practice_proposals,
    evaluate_signal,
)
from orion_backend.contracts.commands import SubmitAttemptPayload
from orion_backend.contracts.models import LearningMap, RubricObservation
from orion_backend.domain.fixtures import CONCEPT, INITIAL_MISSION, empty_learning_map


def context() -> LearningAgentContext:
    return LearningAgentContext(
        learner_id="learner-test",
        session_id="session-test",
        concept=CONCEPT,
        current_mission=INITIAL_MISSION,
        learning_map=empty_learning_map(),
    )


def unresolved_evaluation():
    return MockLearningAgent().evaluate_teach_back(
        SubmitAttemptPayload(
            response_text="Correlation does not prove causation. I am not sure what explains both.",
            confidence=2,
        ),
        context(),
    )


def complete_evaluation():
    return MockLearningAgent().evaluate_teach_back(
        SubmitAttemptPayload(
            response_text=(
                "Correlation and association do not prove causation. Summer weather affects both "
                "outcomes, they both rise together, and I would compare data."
            ),
            confidence=4,
        ),
        context(),
    )


def test_repeated_requests_reuse_one_pending_slot_even_with_new_agent_ids() -> None:
    agent = MockLearningAgent()
    first_candidate = agent.propose_next_nodes("practice", context())[0]
    first = bound_practice_proposals(
        learning_map=empty_learning_map(),
        evaluation=unresolved_evaluation(),
        existing_proposals=[],
        incoming_proposals=[first_candidate],
    )

    replacement_node = first_candidate.node.model_copy(update={"id": "pending-practice-replacement"})
    replacement_metadata = first_candidate.metadata.model_copy(update={"proposal_id": "new-provider-id"})
    second_candidate = first_candidate.model_copy(
        update={
            "proposal_id": "new-provider-id",
            "node": replacement_node,
            "metadata": replacement_metadata,
        },
        deep=True,
    )
    second = bound_practice_proposals(
        learning_map=empty_learning_map(),
        evaluation=unresolved_evaluation(),
        existing_proposals=first.proposals,
        incoming_proposals=[second_candidate],
    )

    assert first.action == "proposed"
    assert second.action == "reused"
    assert len(second.proposals) == 1
    assert second.proposals[0].proposal_id == first.proposals[0].proposal_id
    assert second.proposals[0].node.id == "pending-practice-replacement"


def test_complete_high_score_suppresses_practice_star() -> None:
    evaluation = complete_evaluation()
    signal = evaluate_signal(evaluation)
    candidate = MockLearningAgent().propose_next_nodes("practice", context())[0]

    result = bound_practice_proposals(
        learning_map=empty_learning_map(),
        evaluation=evaluation,
        existing_proposals=[],
        incoming_proposals=[candidate],
    )

    assert signal.score_percent == 100
    assert signal.complete is True
    assert result.proposals == ()
    assert result.action == "suppressed"


def test_high_score_with_missing_move_reuses_existing_slot_without_growth() -> None:
    agent = MockLearningAgent()
    slot = agent.propose_next_nodes("practice", context())[0]
    evaluation = unresolved_evaluation().model_copy(
        update={
            "rubric_observations": [
                RubricObservation(
                    criterion_id=f"move-{index}",
                    result="partial" if index == 0 else "present",
                    explanation="bounded test rubric",
                )
                for index in range(20)
            ]
        }
    )
    signal = evaluate_signal(evaluation)
    candidate = slot.model_copy(update={"proposal_id": "new-provider-id"}, deep=True)
    candidate = candidate.model_copy(
        update={"metadata": candidate.metadata.model_copy(update={"proposal_id": "new-provider-id"})},
        deep=True,
    )

    result = bound_practice_proposals(
        learning_map=empty_learning_map(),
        evaluation=evaluation,
        existing_proposals=[slot],
        incoming_proposals=[candidate],
    )

    assert signal.score_percent == 98
    assert signal.score_percent >= HIGH_SCORE_THRESHOLD
    assert signal.required_move_missing is True
    assert result.action == "reused"
    assert len(result.proposals) == 1
    assert result.proposals[0].proposal_id == slot.proposal_id


def test_unresolved_answer_creates_at_most_one_focused_proposal() -> None:
    agent = MockLearningAgent()
    candidates = agent.propose_next_nodes("practice", context())
    extra = candidates[0].model_copy(
        update={
            "proposal_id": "second-provider-id",
            "metadata": candidates[0].metadata.model_copy(update={"proposal_id": "second-provider-id"}),
            "node": candidates[0].node.model_copy(update={"id": "second-practice-node"}),
        },
        deep=True,
    )

    result = bound_practice_proposals(
        learning_map=empty_learning_map(),
        evaluation=unresolved_evaluation(),
        existing_proposals=[],
        incoming_proposals=[candidates[0], extra],
    )

    assert result.action == "proposed"
    assert len(result.proposals) == 1


def test_three_approved_practice_nodes_suppress_new_proposals() -> None:
    agent = MockLearningAgent()
    candidate = agent.propose_next_nodes("practice", context())[0]
    approved_nodes = [
        candidate.node.model_copy(update={"id": f"approved-practice-{index}", "status": "approved"})
        for index in range(MAX_APPROVED_PRACTICE_NODES)
    ]
    learning_map = empty_learning_map().model_copy(
        update={"status": "approved", "nodes": approved_nodes},
        deep=True,
    )

    result = bound_practice_proposals(
        learning_map=learning_map,
        evaluation=unresolved_evaluation(),
        existing_proposals=[],
        incoming_proposals=[candidate],
    )

    assert approved_practice_node_count(learning_map) == MAX_APPROVED_PRACTICE_NODES
    assert result.proposals == ()
    assert result.action == "suppressed"


def post_command(client: TestClient, session_id: str, command_id: str, command_type: str, payload: dict, expected: int | None = None):
    body = {"commandId": command_id, "type": command_type, "payload": payload}
    if expected is not None:
        body["expectedSnapshotVersion"] = expected
    return client.post(f"/api/v1/sessions/{session_id}/commands", json=body)


def approved_map(client: TestClient, session_id: str) -> dict:
    initial = client.get(f"/api/v1/sessions/{session_id}/snapshot").json()
    proposed = post_command(
        client,
        session_id,
        "goal-1",
        "propose-learning-map",
        {"displayName": "Test learner", "topic": "Testing", "outcome": "explain a test", "audience": "a peer"},
        initial["snapshotVersion"],
    ).json()
    return post_command(
        client,
        session_id,
        "approve-1",
        "approve-learning-map",
        {"proposalId": proposed["mapProposal"]["proposalId"], "nodes": proposed["learningMap"]["nodes"]},
        proposed["snapshotVersion"],
    ).json()


def submit_unresolved(client: TestClient, session_id: str, command_id: str, expected: int) -> dict:
    attempted = post_command(
        client,
        session_id,
        command_id,
        "submit-attempt",
        {"responseText": "Correlation does not prove causation. I am not sure what explains both.", "confidence": 2},
        expected,
    ).json()
    candidates = attempted["evaluationProposal"]["gapProposals"]
    selected = post_command(
        client,
        session_id,
        f"{command_id}-select",
        "select-hypothesis",
        {"candidateId": candidates[0]["candidateId"]},
        attempted["snapshotVersion"],
    ).json()
    return post_command(
        client,
        session_id,
        f"{command_id}-dismiss",
        "decide-gap",
        {"decision": "dismiss"},
        selected["snapshotVersion"],
    ).json()


def request_nodes(client: TestClient, session_id: str, command_id: str, expected: int) -> dict:
    return post_command(
        client,
        session_id,
        command_id,
        "request-node-proposals",
        {"reason": "I still feel unsure."},
        expected,
    ).json()


def test_service_requires_current_teachback_before_requesting_practice_nodes(client: TestClient) -> None:
    session_id = "practice-context-required-session"
    approved = approved_map(client, session_id)

    response = post_command(
        client,
        session_id,
        "request-without-teachback",
        "request-node-proposals",
        {"reason": "I still feel unsure."},
        approved["snapshotVersion"],
    )

    assert response.status_code == 200
    body = response.json()
    assert body["nodeProposals"] == []
    assert body["operation"] == {
        "state": "error",
        "label": "Complete a teach-back first",
        "detail": "A practice recommendation needs the current teach-back and its evaluation.",
        "recoverable": True,
    }


def test_service_does_not_reuse_pending_proposal_without_current_teachback(client: TestClient) -> None:
    session_id = "practice-stale-context-session"
    approved = approved_map(client, session_id)
    teachback = submit_unresolved(client, session_id, "attempt-1", approved["snapshotVersion"])
    pending = request_nodes(client, session_id, "request-1", teachback["snapshotVersion"])
    pending_id = pending["nodeProposals"][0]["proposalId"]

    # Simulate a persisted snapshot whose old proposal remains visible but
    # whose current teach-back context is no longer available. The service
    # guard must preserve the proposal history without refreshing/reusing it.
    service = client.app.state.orion_service
    current = service.get_snapshot(session_id)
    stale = current.model_copy(update={"attempt": None, "evaluation_proposal": None}, deep=True)
    saved = service.repository.save(stale, expected_version=current.snapshot_version)

    response = post_command(
        client,
        session_id,
        "request-with-stale-context",
        "request-node-proposals",
        {"reason": "I still feel unsure."},
        saved.snapshot_version,
    )

    assert response.status_code == 200
    body = response.json()
    assert [item["proposalId"] for item in body["nodeProposals"]] == [pending_id]
    assert body["operation"]["label"] == "Complete a teach-back first"


def test_service_reuses_recommendation_and_stops_at_three_approved_nodes(client: TestClient) -> None:
    session_id = "bounded-service-session"
    approved = approved_map(client, session_id)

    first_attempt = submit_unresolved(client, session_id, "attempt-1", approved["snapshotVersion"])
    first_request = request_nodes(client, session_id, "request-1", first_attempt["snapshotVersion"])
    first_proposal_id = first_request["nodeProposals"][0]["proposalId"]
    repeated = request_nodes(client, session_id, "request-2", first_request["snapshotVersion"])
    assert len(repeated["nodeProposals"]) == 1
    assert repeated["nodeProposals"][0]["proposalId"] == first_proposal_id

    second = post_command(
        client,
        session_id,
        "approve-node-1",
        "approve-node-proposal",
        {"proposalId": first_proposal_id},
        repeated["snapshotVersion"],
    ).json()
    assert approved_practice_node_count(LearningMap.model_validate(second["learningMap"])) == 2

    restarted = post_command(client, session_id, "restart-1", "restart", {}, second["snapshotVersion"]).json()
    second_attempt = submit_unresolved(client, session_id, "attempt-2", restarted["snapshotVersion"])
    second_request = request_nodes(client, session_id, "request-3", second_attempt["snapshotVersion"])
    second_proposal_id = second_request["nodeProposals"][-1]["proposalId"]
    third = post_command(
        client,
        session_id,
        "approve-node-2",
        "approve-node-proposal",
        {"proposalId": second_proposal_id},
        second_request["snapshotVersion"],
    ).json()

    restarted_again = post_command(client, session_id, "restart-2", "restart", {}, third["snapshotVersion"]).json()
    third_attempt = submit_unresolved(client, session_id, "attempt-3", restarted_again["snapshotVersion"])
    capped = request_nodes(client, session_id, "request-4", third_attempt["snapshotVersion"])

    assert approved_practice_node_count(LearningMap.model_validate(third["learningMap"])) == MAX_APPROVED_PRACTICE_NODES
    assert not [
        item
        for item in capped["nodeProposals"]
        if item["node"]["kind"] == "practice" and item["metadata"]["approvalState"] == "pending"
    ]
    assert capped["operation"]["label"] == "Practice node not added"


def test_approving_one_sibling_practice_proposal_rejects_the_other(client: TestClient) -> None:
    session_id = "practice-sibling-set-session"
    approved = approved_map(client, session_id)
    teachback = submit_unresolved(client, session_id, "sibling-attempt", approved["snapshotVersion"])
    pending = request_nodes(client, session_id, "sibling-request", teachback["snapshotVersion"])
    first = pending["nodeProposals"][0]

    service = client.app.state.orion_service
    current = service.get_snapshot(session_id)
    first_model = current.node_proposals[0]
    sibling = first_model.model_copy(
        update={
            "proposal_id": "sibling-practice-proposal",
            "node": first_model.node.model_copy(update={"id": "sibling-practice-node"}),
            "metadata": first_model.metadata.model_copy(update={"proposal_id": "sibling-practice-proposal"}),
        },
        deep=True,
    )
    seeded = current.model_copy(update={"node_proposals": [first_model, sibling]}, deep=True)
    saved = service.repository.save(seeded, expected_version=current.snapshot_version)

    result = post_command(
        client,
        session_id,
        "approve-sibling-first",
        "approve-node-proposal",
        {"proposalId": first["proposalId"]},
        saved.snapshot_version,
    ).json()
    states = {item["proposalId"]: item["metadata"]["approvalState"] for item in result["nodeProposals"]}

    assert states[first["proposalId"]] == "approved"
    assert states["sibling-practice-proposal"] == "rejected"
    assert any(node["id"] == first["node"]["id"] for node in result["learningMap"]["nodes"])
