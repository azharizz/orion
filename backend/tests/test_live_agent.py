from __future__ import annotations

from dataclasses import replace
from typing import Any

import pytest

from orion_backend.agent.live_agent import LiveLearningAgent, _endpoint_url
from orion_backend.agent.mock_agent import MockLearningAgent
from orion_backend.agent.ports import LearningAgentContext
from orion_backend.contracts.commands import SubmitAttemptPayload
from orion_backend.contracts.models import AgentProviderTrace, LearningGoalInput, model_payload
from orion_backend.domain.fixtures import CONCEPT, INITIAL_MISSION, empty_learning_map
from orion_backend.errors import AdapterValidationError, InfrastructureUnavailableError
from orion_backend.ports import McpRetrievalRequest, McpRetrievalResult


class StaticGateway:
    def __init__(self, outputs: list[Any], trace: AgentProviderTrace | None = None) -> None:
        self.outputs = list(outputs)
        self.last_trace = trace

    def chat_json(self, *, system: str, user: str, response_schema: dict[str, Any] | None = None, **_: Any) -> Any:
        del system, user
        del response_schema
        return self.outputs.pop(0)

    def embed(self, text: str) -> tuple[float, ...]:
        del text
        return (1.0, 0.0, 0.0)


class CountingGateway(StaticGateway):
    def __init__(self, outputs: list[Any]) -> None:
        super().__init__(outputs)
        self.chat_calls = 0

    def chat_json(self, *, system: str, user: str, response_schema: dict[str, Any] | None = None, **kwargs: Any) -> Any:
        self.chat_calls += 1
        return super().chat_json(system=system, user=user, response_schema=response_schema, **kwargs)


class CapturingGateway(StaticGateway):
    def __init__(self, outputs: list[Any]) -> None:
        super().__init__(outputs)
        self.prompts: list[str] = []

    def chat_json(self, *, system: str, user: str, response_schema: dict[str, Any] | None = None, **kwargs: Any) -> Any:
        self.prompts.append(user)
        return super().chat_json(system=system, user=user, response_schema=response_schema, **kwargs)


class EmptyMcp:
    async def retrieve(self, request: McpRetrievalRequest) -> McpRetrievalResult:
        return McpRetrievalResult(
            tool_name=request.tool_name,
            records=(),
            structured=True,
            provenance={"provider": "managed-mcp-fixture"},
        )


def context() -> LearningAgentContext:
    return LearningAgentContext(
        learner_id="learner-live-test",
        session_id="session-live-test",
        concept=CONCEPT,
        current_mission=INITIAL_MISSION,
        learning_map=empty_learning_map(),
        learning_goal=LearningGoalInput(
            display_name="Test learner",
            topic="Causal reasoning",
            outcome="explain a causal claim",
            audience="a peer",
        ),
    )


def map_draft(proposal: Any) -> dict[str, Any]:
    mission = proposal.map.starter_mission
    return {
        "nodes": [
            {
                "id": node.id,
                "kind": node.kind,
                "label": node.label,
                "detail": node.detail,
                "confidence": node.confidence,
            }
            for node in proposal.map.nodes
        ],
        "edges": [
            {"from": edge.from_, "to": edge.to, "relation": edge.relation}
            for edge in proposal.map.edges
        ],
        "missionTitle": mission.title,
        "missionPrompt": mission.prompt,
        "missionScaffold": mission.scaffold,
    }


def test_live_agent_runs_fixed_workflow_and_keeps_proposals_pending() -> None:
    mock = MockLearningAgent()
    goal = context().learning_goal
    assert goal is not None
    map_proposal = mock.propose_learning_map(goal, context())
    evaluation = mock.evaluate_teach_back(
        SubmitAttemptPayload(response_text="A clear example needs evidence.", confidence=3),
        context(),
    )
    node_proposals = mock.propose_next_nodes("one more example", context())
    gateway = StaticGateway(
        [
            map_draft(map_proposal),
            model_payload(evaluation),
            {"proposals": [model_payload(item) for item in node_proposals]},
        ],
        trace=AgentProviderTrace(
            provider="bedrock",
            model_id="openai.gpt-5.6-luna",
            region="us-east-1",
            request_id="req-live-agent-test",
            latency_ms=17,
        ),
    )
    agent = LiveLearningAgent(gateway, EmptyMcp(), embedding_dimensions=3)  # type: ignore[arg-type]

    proposed_map = agent.propose_learning_map(goal, context())
    proposed_evaluation = agent.evaluate_teach_back(
        SubmitAttemptPayload(response_text="A clear example needs evidence.", confidence=3),
        context(),
    )
    proposed_nodes = agent.propose_next_nodes("one more example", context())

    assert proposed_map.metadata.mode == "live"
    assert proposed_map.metadata.provider == "bedrock"
    assert proposed_map.metadata.model_id == "openai.gpt-5.6-luna"
    assert proposed_map.metadata.region == "us-east-1"
    assert proposed_map.metadata.request_id == "req-live-agent-test"
    assert proposed_map.metadata.latency_ms == 17
    assert proposed_map.metadata.approval_state == "pending"
    assert proposed_map.map.metadata.mode == "live"
    assert proposed_map.map.metadata.provider == "bedrock"
    assert proposed_map.map.metadata.proposal_id == proposed_map.proposal_id
    assert all(node.source == "live-agent" for node in proposed_map.map.nodes)
    assert proposed_evaluation.metadata.mode == "live"
    assert proposed_evaluation.metadata.provider == "bedrock"
    assert proposed_evaluation.metadata.model_id == "openai.gpt-5.6-luna"
    assert proposed_evaluation.metadata.approval_state == "pending"
    assert proposed_nodes[0].node.status == "pending"
    assert proposed_nodes[0].metadata.provider == "bedrock"
    assert proposed_nodes[0].metadata.approval_state == "pending"
    assert proposed_nodes[0].node.source == "live-agent"
    assert agent.embed_memory("memory") == (1.0, 0.0, 0.0)


def test_live_agent_rejects_invalid_first_map_without_a_second_provider_call() -> None:
    mock = MockLearningAgent()
    goal = context().learning_goal
    assert goal is not None
    expected = mock.propose_learning_map(goal, context())
    gateway = CountingGateway([{"invalid": True}, map_draft(expected)])
    agent = LiveLearningAgent(gateway, EmptyMcp(), embedding_dimensions=3)  # type: ignore[arg-type]

    with pytest.raises(InfrastructureUnavailableError, match="invalid learning-map JSON"):
        agent.propose_learning_map(goal, context())

    assert gateway.chat_calls == 1


def test_live_agent_expands_compact_map_draft_into_contract() -> None:
    mock = MockLearningAgent()
    goal = context().learning_goal
    assert goal is not None
    expected = mock.propose_learning_map(goal, context())
    gateway = StaticGateway([map_draft(expected)])
    agent = LiveLearningAgent(gateway, EmptyMcp(), embedding_dimensions=3)  # type: ignore[arg-type]

    proposal = agent.propose_learning_map(goal, context())

    assert proposal.metadata.proposal_id == proposal.proposal_id
    assert proposal.map.metadata.proposal_id == proposal.proposal_id
    assert all(node.source == "live-agent" for node in proposal.map.nodes)


def test_live_agent_rejects_replay_content_for_an_unrelated_goal() -> None:
    base_context = context()
    unrelated_goal = LearningGoalInput(
        display_name="Test learner",
        topic="Photosynthesis",
        outcome="explain energy conversion with evidence",
        audience="a curious beginner",
    )
    unrelated_context = LearningAgentContext(
        learner_id=base_context.learner_id,
        session_id=base_context.session_id,
        concept=base_context.concept,
        current_mission=base_context.current_mission,
        learning_map=base_context.learning_map,
        learning_goal=unrelated_goal,
    )
    expected = MockLearningAgent().propose_learning_map(unrelated_goal, unrelated_context)
    stale = map_draft(expected)
    stale["missionTitle"] = "Teach the summer coincidence"
    stale["missionPrompt"] = "Ice-cream sales and drowning incidents rise together during summer."
    stale["missionScaffold"] = "Explain why correlation does not prove causation."
    for node in stale["nodes"]:
        node["label"] = "Correlation evidence"
        node["detail"] = "Ice-cream sales and drowning incidents are correlated."

    # A first-run map rejects unrelated content without opening a second
    # provider request inside the short worker budget.
    gateway = StaticGateway([stale, stale])
    agent = LiveLearningAgent(gateway, EmptyMcp(), embedding_dimensions=3)  # type: ignore[arg-type]

    with pytest.raises(AdapterValidationError, match="unrelated to the selected learning goal"):
        agent.propose_learning_map(unrelated_goal, unrelated_context)


def test_live_agent_rejects_goal_content_missing_topic_outcome_or_audience_anchor() -> None:
    base_context = context()
    goal = LearningGoalInput(
        display_name="Test learner",
        topic="Photosynthesis",
        outcome="explain energy conversion with evidence",
        audience="a curious beginner",
    )
    unrelated_context = LearningAgentContext(
        learner_id=base_context.learner_id,
        session_id=base_context.session_id,
        concept=base_context.concept,
        current_mission=base_context.current_mission,
        learning_map=base_context.learning_map,
        learning_goal=goal,
    )
    stale = {
        "nodes": [
            {"id": f"node-{index}", "kind": "concept", "label": "General idea", "detail": "Explain the idea clearly.", "confidence": 0.8}
            for index in range(6)
        ],
        "edges": [],
        "missionTitle": "Teach clearly",
        "missionPrompt": "Explain the idea to a learner.",
        "missionScaffold": "Start with an example.",
    }
    # A first-run map rejects unrelated content without opening a second
    # provider request inside the short worker budget.
    gateway = StaticGateway([stale, stale])
    agent = LiveLearningAgent(gateway, EmptyMcp(), embedding_dimensions=3)  # type: ignore[arg-type]

    with pytest.raises(AdapterValidationError, match="unrelated to the selected learning goal"):
        agent.propose_learning_map(goal, unrelated_context)


def test_live_agent_repairs_valid_but_unrelated_map_once() -> None:
    base_context = context()
    base_context = replace(base_context, learning_map=base_context.learning_map.model_copy(update={"status": "approved"}))
    goal = base_context.learning_goal
    assert goal is not None
    expected = MockLearningAgent().propose_learning_map(goal, base_context)
    stale = map_draft(expected)
    stale["missionTitle"] = "Teach the summer coincidence"
    stale["missionPrompt"] = "Ice-cream sales and drowning incidents rise together during summer."
    stale["missionScaffold"] = "Explain why correlation does not prove causation."
    for node in stale["nodes"]:
        node["label"] = "Summer coincidence"
        node["detail"] = "Ice-cream sales and drowning incidents are correlated."

    gateway = CountingGateway([stale, map_draft(expected)])
    agent = LiveLearningAgent(gateway, EmptyMcp(), embedding_dimensions=3)  # type: ignore[arg-type]

    proposal = agent.propose_learning_map(goal, base_context)

    assert proposal.map.starter_mission.title == expected.map.starter_mission.title
    assert gateway.chat_calls == 2


def test_live_agent_accepts_constituent_topic_content_without_repeating_topic_name() -> None:
    base_context = context()
    goal = LearningGoalInput(
        display_name="Test learner",
        topic="Photosynthesis",
        outcome="explain how plants turn light into stored chemical energy with evidence",
        audience="a curious beginner",
    )
    constituent_content = {
        "nodes": [
            {
                "id": f"node-{index}",
                "kind": "concept",
                "label": label,
                "detail": detail,
                "confidence": 0.8,
            }
            for index, (label, detail) in enumerate(
                [
                    ("Light as energy input", "Plants capture light energy with pigments."),
                    ("Water split", "Light reactions release oxygen from water."),
                    ("Chemical storage", "Carbon compounds store energy in chemical bonds."),
                    ("Evidence check", "Compare oxygen release in light and darkness."),
                    ("Teach the mechanism", "Use a concrete example for a curious beginner."),
                    ("Transfer", "Explain the process in a new plant example."),
                ],
                start=1,
            )
        ],
        "edges": [],
        "missionTitle": "Turn light into stored energy",
        "missionPrompt": "Explain how plants capture light and store chemical energy for a curious beginner.",
        "missionScaffold": "Use one example and name the evidence you would compare.",
    }
    unrelated_context = LearningAgentContext(
        learner_id=base_context.learner_id,
        session_id=base_context.session_id,
        concept=base_context.concept,
        current_mission=base_context.current_mission,
        learning_map=base_context.learning_map,
        learning_goal=goal,
    )
    gateway = StaticGateway([constituent_content])
    agent = LiveLearningAgent(gateway, EmptyMcp(), embedding_dimensions=3)  # type: ignore[arg-type]

    proposal = agent.propose_learning_map(goal, unrelated_context)

    assert proposal.map.starter_mission.title == "Turn light into stored energy"


def test_live_agent_recomputes_forged_evaluation_result_and_keeps_approval_pending() -> None:
    evaluation = MockLearningAgent().evaluate_teach_back(
        SubmitAttemptPayload(response_text="A clear example needs evidence.", confidence=3),
        context(),
    )
    raw = model_payload(evaluation)
    raw["rubricObservations"] = [
        {
            "criterionId": move,
            "result": "present",
            "evidenceIds": [],
            "explanation": "fixture observation",
        }
        for move in context().current_mission.required_moves
    ]
    raw["evaluationResult"] = {
        "scorePercent": 100,
        "status": "accepted",
        "summary": "forged provider approval",
        "nextMove": None,
    }
    gateway = StaticGateway([raw])
    agent = LiveLearningAgent(gateway, EmptyMcp(), embedding_dimensions=3)  # type: ignore[arg-type]

    result = agent.evaluate_teach_back(
        SubmitAttemptPayload(response_text="A clear example needs evidence.", confidence=3),
        context(),
    )

    assert result.evaluation_result is not None
    assert result.evaluation_result.score_percent == 100
    assert result.evaluation_result.status == "accepted"
    assert result.evaluation_result.summary != "forged provider approval"
    assert result.metadata.approval_state == "pending"


def test_live_agent_clears_provider_selected_hypothesis_before_learner_selection() -> None:
    evaluation = MockLearningAgent().evaluate_teach_back(
        SubmitAttemptPayload(response_text="A clear example needs evidence.", confidence=3),
        context(),
    )
    raw = model_payload(evaluation)
    raw["selectedCandidateId"] = "stale-provider-selection"
    gateway = StaticGateway([raw])
    agent = LiveLearningAgent(gateway, EmptyMcp(), embedding_dimensions=3)  # type: ignore[arg-type]

    result = agent.evaluate_teach_back(
        SubmitAttemptPayload(response_text="A clear example needs evidence.", confidence=3),
        context(),
    )

    assert result.gap_proposals
    assert result.selected_candidate_id is None


def test_live_agent_does_not_send_learner_name_to_model_provider() -> None:
    mock = MockLearningAgent()
    goal = context().learning_goal
    assert goal is not None
    expected = mock.propose_learning_map(goal, context())
    gateway = CapturingGateway([map_draft(expected)])
    agent = LiveLearningAgent(gateway, EmptyMcp(), embedding_dimensions=3)  # type: ignore[arg-type]

    agent.propose_learning_map(goal, context())

    assert gateway.prompts
    assert "Test learner" not in gateway.prompts[0]


def test_openai_compatible_endpoint_accepts_base_or_full_openrouter_url() -> None:
    assert _endpoint_url("https://openrouter.ai/api/v1", "/chat/completions") == (
        "https://openrouter.ai/api/v1/chat/completions"
    )
    assert _endpoint_url("https://openrouter.ai/api/v1/chat/completions", "/embeddings") == (
        "https://openrouter.ai/api/v1/embeddings"
    )
