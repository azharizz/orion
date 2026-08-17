from orion_backend.agent.scoring import score_teach_back
from orion_backend.contracts.models import (
    AgentProposalMetadata,
    EvaluationProposal,
    RubricObservation,
    model_payload,
)


def observation(criterion_id: str, result: str) -> RubricObservation:
    return RubricObservation(
        criterion_id=criterion_id,
        result=result,  # type: ignore[arg-type]
        explanation="fixture observation",
    )


def test_present_scores_one_hundred_and_is_accepted() -> None:
    result = score_teach_back(
        ["state the core idea"],
        [observation("state the core idea", "present")],
    )

    assert result.model_dump(by_alias=True) == {
        "scorePercent": 100,
        "status": "accepted",
        "summary": "1 of 1 required moves are present (100% rubric score).",
        "nextMove": None,
    }


def test_partial_scores_fifty_and_requires_revision() -> None:
    result = score_teach_back(
        ["give one concrete example"],
        [observation("give one concrete example", "partial")],
    )

    assert result.score_percent == 50
    assert result.status == "needs_revision"
    assert result.next_move == "give one concrete example"


def test_uncertain_scores_twenty_five_and_is_not_accepted() -> None:
    result = score_teach_back(
        ["name the evidence"],
        [observation("name the evidence", "uncertain")],
    )

    assert result.score_percent == 25
    assert result.status == "uncertain"
    assert result.next_move == "name the evidence"


def test_missing_scores_zero_and_requires_revision() -> None:
    result = score_teach_back(["name the evidence"], [])

    assert result.score_percent == 0
    assert result.status == "needs_revision"
    assert result.next_move == "name the evidence"


def test_mixed_required_moves_use_the_mean_of_their_deterministic_scores() -> None:
    result = score_teach_back(
        ["first move", "second move", "third move"],
        [
            observation("first move", "present"),
            observation("second move", "partial"),
            observation("third move", "uncertain"),
        ],
    )

    assert result.score_percent == 58
    assert result.status == "needs_revision"
    assert result.next_move == "second move"


def test_conflicting_duplicate_observations_keep_the_lower_untrusted_score() -> None:
    result = score_teach_back(
        ["state the core idea"],
        [
            observation("state the core idea", "present"),
            observation("STATE THE CORE IDEA", "missing"),
            observation("unrelated criterion", "present"),
        ],
    )

    assert result.score_percent == 0
    assert result.status == "needs_revision"


def test_empty_rubric_is_explicitly_uncertain() -> None:
    result = score_teach_back([], [])

    assert result.score_percent == 0
    assert result.status == "uncertain"
    assert result.next_move == "Provide a mission rubric before reviewing this teach-back."


def test_public_evaluation_result_aliases_and_retains_nullable_next_move() -> None:
    result = score_teach_back(["state the core idea"], [observation("state the core idea", "present")])
    proposal = EvaluationProposal(
        metadata=AgentProposalMetadata(
            proposal_id="evaluation-alias",
            mode="mock",
            source_refs=[],
            source_event_ids=[],
            confidence=0.8,
            approval_state="pending",
            source="mock-agent",
            agent_version="test",
            rubric_version="test",
        ),
        observations={},
        evidence=[],
        recommended_action="Review the score.",
        evaluation_result=result,
    )

    assert model_payload(proposal)["evaluationResult"] == {
        "scorePercent": 100,
        "status": "accepted",
        "summary": "1 of 1 required moves are present (100% rubric score).",
        "nextMove": None,
    }
