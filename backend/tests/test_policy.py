from __future__ import annotations

import pytest

from orion_backend.agent.mock_agent import MockLearningAgent
from orion_backend.agent.policy import (
    PolicyViolation,
    validate_map_proposal,
    validate_node_proposals,
)
from orion_backend.agent.ports import LearningAgentContext
from orion_backend.contracts.commands import SubmitAttemptPayload
from orion_backend.contracts.models import LearningGoalInput
from orion_backend.domain.fixtures import CONCEPT, INITIAL_MISSION, empty_learning_map


def context() -> LearningAgentContext:
    return LearningAgentContext(
        learner_id="learner-test",
        session_id="session-test",
        concept=CONCEPT,
        current_mission=INITIAL_MISSION,
        learning_map=empty_learning_map(),
    )


def test_mock_agent_returns_six_pending_nodes_and_valid_edges() -> None:
    proposal = MockLearningAgent().propose_learning_map(
        input=LearningGoalInput(display_name="Test learner", topic="Causal reasoning", outcome="explain a causal claim", audience="a peer"),
        context=context(),
    )

    assert 4 <= len(proposal.map.nodes) <= 8
    assert proposal.status == "pending"
    assert proposal.metadata.approval_state == "pending"
    assert all(node.status == "proposed" for node in proposal.map.nodes)
    assert {edge.from_ for edge in proposal.map.edges} <= {node.id for node in proposal.map.nodes}
    assert {edge.to for edge in proposal.map.edges} <= {node.id for node in proposal.map.nodes}


def test_policy_rejects_an_agent_approval() -> None:
    proposal = MockLearningAgent().propose_learning_map(
        input=LearningGoalInput(display_name="Test learner", topic="Causal reasoning", outcome="explain a causal claim", audience="a peer"),
        context=context(),
    )
    invalid = proposal.model_copy(update={"metadata": proposal.metadata.model_copy(update={"approval_state": "approved"})})

    with pytest.raises(PolicyViolation, match="remain pending"):
        validate_map_proposal(invalid)


def test_policy_rejects_approval_hidden_in_map_metadata() -> None:
    proposal = MockLearningAgent().propose_learning_map(
        input=LearningGoalInput(display_name="Test learner", topic="Causal reasoning", outcome="explain a causal claim", audience="a peer"),
        context=context(),
    )
    invalid_map = proposal.map.model_copy(
        update={"metadata": proposal.map.metadata.model_copy(update={"approval_state": "approved"})}
    )

    with pytest.raises(PolicyViolation, match="metadata must remain pending"):
        validate_map_proposal(proposal.model_copy(update={"map": invalid_map}))


def test_policy_rejects_duplicate_recommended_node_ids() -> None:
    agent = MockLearningAgent()
    proposals = agent.propose_next_nodes("practice", context())
    duplicate = proposals[0].model_copy(update={"proposal_id": "another-proposal"})

    with pytest.raises(PolicyViolation, match="node IDs must be unique"):
        validate_node_proposals([proposals[0], duplicate])


def test_evaluation_is_structured_and_pending() -> None:
    evaluation = MockLearningAgent().evaluate_teach_back(
        SubmitAttemptPayload(response_text="Correlation does not prove causation.", confidence=2),
        context(),
    )

    assert evaluation.metadata.mode == "mock"
    assert evaluation.metadata.approval_state == "pending"
    assert evaluation.gap_proposal is not None
    assert evaluation.gap_proposal.status == "HYPOTHESIS"
    assert {item.id for item in evaluation.evidence} == {"evidence-non-causation", "evidence-third-variable", "evidence-test"}
