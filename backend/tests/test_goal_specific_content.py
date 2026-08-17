from __future__ import annotations

import json

from orion_backend.application.service import OrionService
from orion_backend.config import Settings
from orion_backend.contracts.commands import (
    ApproveLearningMapPayload,
    SelectHypothesisPayload,
    SubmitAttemptPayload,
)

LEGACY_CONTENT = ("ice-cream", "drowning", "correlation")


def assert_no_legacy_content(value: object) -> None:
    serialized = json.dumps(value, ensure_ascii=False).lower()
    for phrase in LEGACY_CONTENT:
        assert phrase not in serialized, f"legacy fixture content leaked: {phrase}"


def test_new_goal_path_stays_goal_specific_end_to_end(client) -> None:
    session_id = "photosynthesis-goal-session"
    initial = client.get(f"/api/v1/sessions/{session_id}/snapshot").json()
    assert_no_legacy_content(initial)

    proposed = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        json={
            "commandId": "goal-photosynthesis",
            "type": "propose-learning-map",
            "payload": {
                "displayName": "Test learner",
                "topic": "Photosynthesis",
                "outcome": "explain energy conversion with evidence",
                "audience": "a curious beginner",
                "background": "The learner already knows plants need light.",
            },
            "expectedSnapshotVersion": initial["snapshotVersion"],
        },
    ).json()
    assert proposed["concept"]["title"] == "Photosynthesis"
    assert proposed["concept"]["conceptId"] == "concept-goal-photosynthesis"
    assert proposed["learningMap"]["starterMission"]["prompt"].find("Photosynthesis") >= 0
    assert proposed["learningMap"]["starterMission"]["scaffold"].find("plants need light") >= 0
    assert_no_legacy_content(proposed)

    proposal = proposed["mapProposal"]
    approved = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        json={
            "commandId": "approve-photosynthesis",
            "type": "approve-learning-map",
            "payload": {
                "proposalId": proposal["proposalId"],
                "nodes": proposal["map"]["nodes"],
            },
            "expectedSnapshotVersion": proposed["snapshotVersion"],
        },
    ).json()
    assert approved["currentMission"]["title"] == "Explain Photosynthesis for a curious beginner"
    assert "energy conversion with evidence" in approved["currentMission"]["prompt"]
    assert "curious beginner" in approved["intervention"]["prompt"]
    assert_no_legacy_content(approved)

    attempted = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        json={
            "commandId": "attempt-photosynthesis",
            "type": "submit-attempt",
            "payload": {
            "responseText": "Photosynthesis converts light into stored chemical energy. For example, leaves use light in a garden.",
                "confidence": 3,
            },
            "expectedSnapshotVersion": approved["snapshotVersion"],
        },
    ).json()
    assert "activeGap" not in attempted
    assert len(attempted["evaluationProposal"]["gapProposals"]) == 1
    selected = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        json={
            "commandId": "select-photosynthesis-hypothesis",
            "type": "select-hypothesis",
            "payload": {"candidateId": attempted["evaluationProposal"]["gapProposals"][0]["candidateId"]},
            "expectedSnapshotVersion": attempted["snapshotVersion"],
        },
    ).json()
    assert "Photosynthesis" in selected["activeGap"]["plainLanguage"]
    assert "Photosynthesis" in selected["intervention"]["prompt"]
    assert all("Photosynthesis" in item["detail"] or "Photosynthesis" in item["label"] or item["id"] == "evidence-grounding" for item in selected["evaluationProposal"]["evidence"])
    assert_no_legacy_content(selected)

    confirmed = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        json={
            "commandId": "confirm-photosynthesis",
            "type": "decide-gap",
            "payload": {"decision": "accept"},
            "expectedSnapshotVersion": selected["snapshotVersion"],
        },
    ).json()
    passport = confirmed["passport"]
    assert passport["title"] == "Teach-Back Passport / Photosynthesis"
    assert "energy conversion with evidence" in passport["summary"]
    assert "plants need light" in passport["summary"]
    assert "curious beginner" in passport["learnerTakeaway"]
    assert_no_legacy_content(confirmed)

    restarted = client.post(
        f"/api/v1/sessions/{session_id}/commands",
        json={
            "commandId": "restart-photosynthesis",
            "type": "restart",
            "payload": {},
            "expectedSnapshotVersion": confirmed["snapshotVersion"],
        },
    ).json()
    assert "Photosynthesis" in restarted["currentMission"]["title"]
    assert_no_legacy_content(restarted)


def test_live_passport_builder_uses_goal_content_without_fixture_fallback() -> None:
    service = OrionService(settings=Settings(enable_mock_data=True))
    initial = service.get_snapshot("live-passport-goal")
    proposed = service._propose_map(
        initial,
        initial.learning_map.goal.model_copy(update={
            "display_name": "Test learner",
            "topic": "Urban gardening",
            "outcome": "plan a water-efficient balcony garden",
            "audience": "a first-time gardener",
            "background": "The balcony gets morning sun and has limited water access.",
        }),
    )
    assert proposed.map_proposal is not None
    approved = service._approve_map(
        proposed,
        ApproveLearningMapPayload(
            proposal_id=proposed.map_proposal.proposal_id,
            nodes=proposed.map_proposal.map.nodes,
        ),
    )
    attempted = service._submit_attempt(
        approved,
        SubmitAttemptPayload(
            response_text="Urban gardening can use drip watering and shade-tolerant plants. For example, I would plan the balcony.",
            confidence=3,
        ),
    )
    assert attempted.active_gap is None
    candidate = attempted.evaluation_proposal.gap_proposals[0]
    selected = service._select_hypothesis(
        attempted,
        SelectHypothesisPayload(candidate_id=candidate.candidate_id),
    )
    assert selected.active_gap is not None
    live_passport = OrionService(settings=Settings(enable_mock_data=False), repository=object())._passport(selected, selected.active_gap)
    assert live_passport.title == "Teach-Back Passport / Urban gardening"
    assert "water-efficient balcony garden" in live_passport.summary
    assert "morning sun" in live_passport.summary
    assert_no_legacy_content(live_passport.model_dump())
