from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass

from ..contracts.models import EvaluationProposal, LearningMap, NodeProposal

MAX_APPROVED_PRACTICE_NODES = 3
MAX_NEW_PRACTICE_PROPOSALS = 1
HIGH_SCORE_THRESHOLD = 90


@dataclass(frozen=True)
class EvaluationSignal:
    score_percent: int | None
    complete: bool
    required_move_missing: bool


@dataclass(frozen=True)
class PracticeNodePolicyResult:
    proposals: tuple[NodeProposal, ...]
    action: str
    reason: str


def evaluate_signal(evaluation: EvaluationProposal | None) -> EvaluationSignal:
    """Reduce the existing evaluation contract to a conservative practice signal.

    ``rubric_observations`` is preferred because it preserves partial and
    uncertain outcomes. Older agents only return boolean ``observations``;
    those remain supported without treating provider confidence as mastery.
    """

    if evaluation is None:
        return EvaluationSignal(score_percent=None, complete=False, required_move_missing=True)

    rubric_results = [item.result for item in evaluation.rubric_observations]
    if rubric_results:
        weights = {"present": 1.0, "partial": 0.5, "uncertain": 0.25, "missing": 0.0}
        score = round(100 * sum(weights[result] for result in rubric_results) / len(rubric_results))
        return EvaluationSignal(
            score_percent=score,
            complete=all(result == "present" for result in rubric_results),
            required_move_missing=any(result != "present" for result in rubric_results),
        )

    observations = list(evaluation.observations.values())
    if observations:
        score = round(100 * sum(observations) / len(observations))
        return EvaluationSignal(
            score_percent=score,
            complete=all(observations),
            required_move_missing=not all(observations),
        )

    return EvaluationSignal(score_percent=None, complete=False, required_move_missing=True)


def approved_practice_node_count(learning_map: LearningMap) -> int:
    """Count only approved practice nodes in the active map."""

    return sum(node.kind == "practice" and node.status == "approved" for node in learning_map.nodes)


def _deduplicate(proposals: Iterable[NodeProposal]) -> list[NodeProposal]:
    seen: set[str] = set()
    result: list[NodeProposal] = []
    for proposal in proposals:
        if proposal.proposal_id in seen:
            continue
        seen.add(proposal.proposal_id)
        result.append(proposal)
    return result


def _with_reused_slot(candidate: NodeProposal, slot: NodeProposal) -> NodeProposal:
    """Replace a pending slot while keeping its stable public proposal ID."""

    return candidate.model_copy(
        update={
            "proposal_id": slot.proposal_id,
            "metadata": candidate.metadata.model_copy(update={"proposal_id": slot.proposal_id}),
        },
        deep=True,
    )


def bound_practice_proposals(
    *,
    learning_map: LearningMap,
    evaluation: EvaluationProposal | None,
    existing_proposals: Iterable[NodeProposal],
    incoming_proposals: Iterable[NodeProposal],
) -> PracticeNodePolicyResult:
    """Apply Orion's strict practice-node growth policy.

    The function is intentionally pure so mock and live agents receive the
    same guardrails. Terminal proposal history is retained, while pending
    practice recommendations occupy one replaceable slot.
    """

    existing = _deduplicate(existing_proposals)
    pending_practice = [
        item
        for item in existing
        if item.node.kind == "practice" and item.metadata.approval_state == "pending"
    ]
    terminal = [
        item
        for item in existing
        if not (item.node.kind == "practice" and item.metadata.approval_state == "pending")
    ]
    incoming_practice = [item for item in incoming_proposals if item.node.kind == "practice"]
    bounded_incoming = incoming_practice[:MAX_NEW_PRACTICE_PROPOSALS]
    candidate = bounded_incoming[0] if bounded_incoming else None
    active_node_ids = {node.id for node in learning_map.nodes}
    if candidate and candidate.node.id in active_node_ids:
        candidate = None

    signal = evaluate_signal(evaluation)
    approved_count = approved_practice_node_count(learning_map)
    if approved_count >= MAX_APPROVED_PRACTICE_NODES:
        return PracticeNodePolicyResult(
            proposals=tuple(terminal),
            action="suppressed",
            reason="The active map already has three approved practice nodes.",
        )

    if signal.complete:
        return PracticeNodePolicyResult(
            proposals=tuple(terminal),
            action="suppressed",
            reason="All evaluated required moves are present; no new practice star is needed.",
        )

    # A 90%+ answer can still have one explicit missing/partial move. It may
    # reuse an already-visible slot, but it cannot grow the constellation.
    high_score_with_gap = (
        signal.score_percent is not None
        and signal.score_percent >= HIGH_SCORE_THRESHOLD
        and signal.required_move_missing
    )
    if high_score_with_gap and not pending_practice:
        return PracticeNodePolicyResult(
            proposals=tuple(terminal),
            action="suppressed",
            reason="A required move remains open, but a high-score answer cannot add another star without an existing slot.",
        )

    if pending_practice:
        slot = pending_practice[0]
        replacement = _with_reused_slot(candidate, slot) if candidate else slot
        return PracticeNodePolicyResult(
            proposals=tuple(terminal + [replacement]),
            action="reused",
            reason="One pending practice slot was reused instead of adding another proposal.",
        )

    if candidate:
        return PracticeNodePolicyResult(
            proposals=tuple(terminal + [candidate]),
            action="proposed",
            reason="One focused practice proposal was added for the unresolved teach-back.",
        )

    return PracticeNodePolicyResult(
        proposals=tuple(terminal),
        action="suppressed",
        reason="The agent returned no usable practice proposal.",
    )
