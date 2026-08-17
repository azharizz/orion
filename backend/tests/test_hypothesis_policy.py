from __future__ import annotations

import pytest

from orion_backend.agent.scoring import build_gap_candidates, score_teach_back
from orion_backend.application.service import OrionService
from orion_backend.config import Settings
from orion_backend.contracts.commands import (
    ApproveLearningMapPayload,
    CommandRequest,
    SelectHypothesisPayload,
    SubmitAttemptPayload,
)
from orion_backend.contracts.models import LearningGoalInput, RubricObservation
from orion_backend.infrastructure.mock_repository import InMemorySnapshotRepository


def observation(criterion_id: str, result: str, explanation: str | None = None) -> RubricObservation:
    return RubricObservation(
        criterion_id=criterion_id,
        result=result,  # type: ignore[arg-type]
        explanation=explanation or f"Observation for {criterion_id}.",
    )


def test_accepted_teach_back_creates_zero_candidates() -> None:
    moves = ["state the idea", "give an example", "name the evidence"]
    observations = [observation(move, "present") for move in moves]

    result = score_teach_back(moves, observations)
    candidates = build_gap_candidates(moves, observations, event_id="attempt-accepted")

    assert result.status == "accepted"
    assert result.score_percent == 100
    assert candidates == []


def test_one_unresolved_move_creates_one_candidate() -> None:
    moves = ["state the idea", "give an example", "name the evidence"]
    observations = [
        observation("state the idea", "present"),
        observation("give an example", "missing"),
        observation("name the evidence", "present"),
    ]

    candidates = build_gap_candidates(moves, observations, event_id="attempt-one")

    assert len(candidates) == 1
    assert candidates[0].criterion_id == "give an example"
    assert candidates[0].candidate_id.startswith("hypothesis-attempt-one-")


def test_two_independent_unresolved_moves_create_two_candidates() -> None:
    moves = ["state the idea", "give an example", "name the evidence"]
    observations = [
        observation("state the idea", "present"),
        observation("give an example", "missing"),
        observation("name the evidence", "uncertain"),
    ]

    candidates = build_gap_candidates(moves, observations, event_id="attempt-two")

    assert len(candidates) == 2
    assert {item.criterion_id for item in candidates} == {"give an example", "name the evidence"}


def test_four_independent_unresolved_moves_are_capped_at_three() -> None:
    moves = [f"move {index}" for index in range(4)]
    observations = [observation(move, "missing") for move in moves]

    candidates = build_gap_candidates(moves, observations, event_id="attempt-four")

    assert len(candidates) == 3
    assert [item.criterion_id for item in candidates] == moves[:3]


def test_duplicate_candidates_are_removed_by_type_and_normalized_wording() -> None:
    moves = ["explain the concept", "clarify the concept", "name the evidence"]
    observations = [
        observation("explain the concept", "missing", "The response needs one clearer explanation."),
        observation("clarify the concept", "missing", "  the response needs one clearer explanation. "),
        observation("name the evidence", "present"),
    ]

    candidates = build_gap_candidates(moves, observations, event_id="attempt-dedupe")

    assert len(candidates) == 1
    assert candidates[0].criterion_id == "explain the concept"


def _approved_snapshot(service: OrionService, session_id: str):
    initial = service.get_snapshot(session_id)
    proposed = service._propose_map(
        initial,
        LearningGoalInput(
            display_name="Policy learner",
            topic="Testing",
            outcome="explain a concept",
            audience="a peer",
        ),
    )
    assert proposed.map_proposal is not None
    return service._approve_map(
        proposed,
        ApproveLearningMapPayload(
            proposal_id=proposed.map_proposal.proposal_id,
            nodes=proposed.map_proposal.map.nodes,
        ),
    )


def test_selection_is_the_only_path_to_the_singular_active_gap_and_is_session_scoped(client) -> None:
    session_id = "hypothesis-selection-session"
    initial = client.get(f"/api/v1/sessions/{session_id}/snapshot").json()
    proposed = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        json={
            "commandId": "hypothesis-goal",
            "type": "propose-learning-map",
            "payload": {
                "displayName": "Policy learner",
                "topic": "Learning",
                "outcome": "explain a concept",
                "audience": "a peer",
            },
            "expectedSnapshotVersion": initial["snapshotVersion"],
        },
    ).json()
    approved = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        json={
            "commandId": "hypothesis-approve",
            "type": "approve-learning-map",
            "payload": {
                "proposalId": proposed["mapProposal"]["proposalId"],
                "nodes": proposed["learningMap"]["nodes"],
            },
            "expectedSnapshotVersion": proposed["snapshotVersion"],
        },
    ).json()
    attempted = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        json={
            "commandId": "hypothesis-attempt",
            "type": "submit-attempt",
            "payload": {"responseText": "A careful explanation names the central idea.", "confidence": 2},
            "expectedSnapshotVersion": approved["snapshotVersion"],
        },
    ).json()

    candidates = attempted["evaluationProposal"]["gapProposals"]
    assert len(candidates) == 2
    assert "activeGap" not in attempted

    selected = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        json={
            "commandId": "hypothesis-select",
            "type": "select-hypothesis",
            "payload": {"candidateId": candidates[1]["candidateId"]},
            "expectedSnapshotVersion": attempted["snapshotVersion"],
        },
    ).json()
    assert selected["activeGap"]["gapId"] == candidates[1]["gapId"]
    assert selected["activeGap"]["searchable"] is False
    assert selected["evaluationProposal"]["selectedCandidateId"] == candidates[1]["candidateId"]
    assert len(selected["evaluationProposal"]["gapProposals"]) == 2

    blocked_next_attempt = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        json={
            "commandId": "hypothesis-blocked-next-attempt",
            "type": "submit-attempt",
            "payload": {"responseText": "A second explanation should wait until the current hypothesis is decided.", "confidence": 2},
            "expectedSnapshotVersion": selected["snapshotVersion"],
        },
    ).json()
    assert blocked_next_attempt["operation"]["state"] == "error"
    assert blocked_next_attempt["operation"]["recoverable"] is True

    other_session = client.get("/api/v1/sessions/hypothesis-other/snapshot").json()
    cross_session = client.post(
        "/api/v1/sessions/hypothesis-other/commands",
        json={
            "commandId": "cross-session-select",
            "type": "select-hypothesis",
            "payload": {"candidateId": candidates[1]["candidateId"]},
            "expectedSnapshotVersion": other_session["snapshotVersion"],
        },
    ).json()
    assert "activeGap" not in cross_session
    assert cross_session["operation"]["state"] == "error"


class FailingSaveRepository(InMemorySnapshotRepository):
    fail_next_save = False

    def save_and_store_command(self, *args, **kwargs):  # type: ignore[no-untyped-def]
        if self.fail_next_save:
            self.fail_next_save = False
            raise RuntimeError("simulated transactional failure")
        return super().save_and_store_command(*args, **kwargs)


def test_selection_rollback_leaves_unselected_snapshot_unchanged() -> None:
    repository = FailingSaveRepository()
    service = OrionService(settings=Settings(enable_mock_data=True), repository=repository)
    approved = _approved_snapshot(service, "rollback-session")
    attempted = service._submit_attempt(
        approved,
        SubmitAttemptPayload(
            response_text="A careful explanation names the central idea.",
            confidence=2,
        ),
    )
    repository.save(attempted, expected_version=0)
    candidate_id = attempted.evaluation_proposal.gap_proposals[0].candidate_id
    before = repository.get("rollback-session")
    assert before is not None
    repository.fail_next_save = True

    with pytest.raises(RuntimeError, match="simulated transactional failure"):
        service.execute(
            "rollback-session",
            CommandRequest(
                command_id="rollback-select",
                type="select-hypothesis",
                payload=SelectHypothesisPayload(candidate_id=candidate_id).model_dump(by_alias=True),
            ),
        )

    after = repository.get("rollback-session")
    assert after is not None
    assert after.snapshot_version == before.snapshot_version
    assert after.active_gap is None
    assert after.evaluation_proposal is not None
    assert after.evaluation_proposal.selected_candidate_id is None
