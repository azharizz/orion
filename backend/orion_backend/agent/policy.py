from __future__ import annotations

from collections.abc import Iterable

from ..contracts.models import EvaluationProposal, LearningMap, MapProposal, NodeProposal


class PolicyViolation(ValueError):
    """Raised when an agent proposal violates a learner-safety invariant."""


def validate_map_proposal(proposal: MapProposal) -> MapProposal:
    if proposal.status != "pending" or proposal.metadata.approval_state != "pending":
        raise PolicyViolation("Agent map proposals must remain pending until learner approval.")
    if proposal.map.metadata.approval_state != "pending":
        raise PolicyViolation("Agent map metadata must remain pending until learner approval.")
    if proposal.map.metadata.proposal_id != proposal.proposal_id:
        raise PolicyViolation("Map metadata must use the same proposal ID as the outer proposal.")
    validate_learning_map(proposal.map, proposed=True)
    if proposal.metadata.proposal_id != proposal.proposal_id:
        raise PolicyViolation("Map proposal metadata must use the same proposal ID.")
    return proposal


def validate_learning_map(learning_map: LearningMap, proposed: bool = False) -> LearningMap:
    if proposed and not 4 <= len(learning_map.nodes) <= 8:
        raise PolicyViolation("A proposed learning map must contain between 4 and 8 nodes.")

    node_ids = [node.id for node in learning_map.nodes]
    if len(node_ids) != len(set(node_ids)):
        raise PolicyViolation("Learning map node IDs must be unique.")
    edge_ids = [edge.id for edge in learning_map.edges]
    if len(edge_ids) != len(set(edge_ids)):
        raise PolicyViolation("Learning map edge IDs must be unique.")

    known_nodes = set(node_ids)
    for edge in learning_map.edges:
        if edge.from_ not in known_nodes or edge.to not in known_nodes:
            raise PolicyViolation("Every learning map edge must have valid node endpoints.")

    if proposed:
        if learning_map.status != "proposed":
            raise PolicyViolation("Agent maps must remain proposed until learner approval.")
        if any(node.status != "proposed" for node in learning_map.nodes):
            raise PolicyViolation("Agent-generated map nodes must remain proposed.")
        if any(edge.status != "proposed" for edge in learning_map.edges):
            raise PolicyViolation("Agent-generated map edges must remain proposed.")
    return learning_map


def validate_evaluation(proposal: EvaluationProposal) -> EvaluationProposal:
    if proposal.metadata.approval_state != "pending":
        raise PolicyViolation("Agent evaluations cannot approve or reject learner memory.")
    evidence_ids = [item.id for item in proposal.evidence]
    if len(evidence_ids) != len(set(evidence_ids)):
        raise PolicyViolation("Evaluation evidence IDs must be unique.")
    if proposal.gap_proposal and proposal.gap_proposal.status not in {"OBSERVED", "HYPOTHESIS"}:
        raise PolicyViolation("Agent gap output must remain an observation or hypothesis.")
    candidates = proposal.gap_proposals
    if len(candidates) > 3:
        raise PolicyViolation("An evaluation may contain at most three hypothesis candidates.")
    candidate_ids = [item.candidate_id for item in candidates]
    if len(candidate_ids) != len(set(candidate_ids)):
        raise PolicyViolation("Hypothesis candidate IDs must be unique.")
    gap_ids = [item.gap_id for item in candidates]
    if len(gap_ids) != len(set(gap_ids)):
        raise PolicyViolation("Hypothesis gap IDs must be unique.")
    criterion_ids = [" ".join(item.criterion_id.casefold().split()) for item in candidates]
    if len(criterion_ids) != len(set(criterion_ids)):
        raise PolicyViolation("Hypothesis candidates must map to independent rubric moves.")
    dedupe_keys = [
        (item.type, " ".join(item.plain_language.casefold().split()))
        for item in candidates
    ]
    if len(dedupe_keys) != len(set(dedupe_keys)):
        raise PolicyViolation("Duplicate hypothesis candidates must be removed before persistence.")
    if proposal.selected_candidate_id is not None and proposal.selected_candidate_id not in set(candidate_ids):
        raise PolicyViolation("Selected hypothesis must be one of the pending candidates.")
    if proposal.evaluation_result and proposal.evaluation_result.status == "accepted":
        if proposal.gap_proposal is not None or candidates:
            raise PolicyViolation("Accepted teach-backs cannot create hypothesis candidates.")
    return proposal


def validate_node_proposals(proposals: Iterable[NodeProposal]) -> list[NodeProposal]:
    result = list(proposals)
    ids = [item.proposal_id for item in result]
    if len(ids) != len(set(ids)):
        raise PolicyViolation("Node proposal IDs must be unique.")
    node_ids = [item.node.id for item in result]
    if len(node_ids) != len(set(node_ids)):
        raise PolicyViolation("Recommended node IDs must be unique.")
    for proposal in result:
        if proposal.metadata.approval_state != "pending":
            raise PolicyViolation("Agent node proposals must remain pending.")
        if proposal.metadata.proposal_id != proposal.proposal_id:
            raise PolicyViolation("Node proposal metadata must use the same proposal ID.")
        if proposal.node.status != "pending":
            raise PolicyViolation("Recommended nodes must remain pending.")
    return result
