from __future__ import annotations

import re

from ..contracts.commands import SubmitAttemptPayload
from ..contracts.models import (
    AgentProposalMetadata,
    EvaluationProposal,
    EvidenceItem,
    GapProposal,
    LearningGoalInput,
    LearningMap,
    LearningMapEdge,
    LearningMapNode,
    MapProposal,
    NodeProposal,
    RubricObservation,
)
from ..domain.fixtures import CONCEPT_ID, goal_quest_missions, initial_mission_for_goal, slug
from .policy import validate_evaluation, validate_map_proposal, validate_node_proposals
from .ports import LearningAgentContext, LearningAgentPort
from .scoring import build_gap_candidates, score_teach_back


def _metadata(proposal_id: str, confidence: float, refs: list[str], event_ids: list[str] | None = None) -> AgentProposalMetadata:
    return AgentProposalMetadata(
        proposal_id=proposal_id,
        mode="mock",
        source_refs=refs,
        source_event_ids=event_ids or [],
        confidence=confidence,
        approval_state="pending",
        source="mock-agent",
        agent_version="orion-mock-agent-v1",
        rubric_version="goal-map-rubric-v1",
    )


def _node(node_id: str, kind: str, label: str, detail: str, confidence: float, refs: list[str]) -> LearningMapNode:
    return LearningMapNode(
        id=node_id,
        kind=kind,  # type: ignore[arg-type]
        label=label,
        detail=detail,
        status="proposed",
        source="mock-agent",
        confidence=confidence,
        source_refs=refs,
    )


def _edge(edge_id: str, source: str, target: str, relation: str) -> LearningMapEdge:
    return LearningMapEdge(
        id=edge_id,
        from_=source,
        to=target,
        relation=relation,  # type: ignore[arg-type]
        status="proposed",
    )


def _starter_mission(input: LearningGoalInput, concept_id: str):
    return initial_mission_for_goal(input, concept_id)


def _correlation_observations(text: str) -> dict[str, bool]:
    value = text.lower()
    association = bool(re.search(r"\b(correlation|correlated|association|associated|rise together)\b", value))
    non_causal = bool(re.search(r"\b(not|does not|doesn't|cannot|can't|no)\b[^.!?]{0,70}\b(cause|causal|prove|proof)\b", value))
    factor = bool(re.search(r"\b(rain|rainfall|weather|season|summer|temperature|traffic|workload|stress|deadline|confounder|shared cause)\b", value))
    uncertain = bool(re.search(r"\b(not sure|unsure|don't know|cannot|can't|need to)\b[^.!?]{0,45}\b(name|identify|explain|connect)\b", value))
    relationship = bool(re.search(r"\b(affect|affected|explain|explains|cause|causes|influence|drive|lead|account)\w*\b", value))
    connects = factor and not uncertain and relationship and bool(re.search(r"\b(both|each|shared|same)\b", value))
    test = connects and bool(re.search(r"\b(compare|comparison|control|experiment|test|measure|data)\b", value))
    return {
        "identifiesNonCausation": association and non_causal,
        "namesThirdVariable": factor and not uncertain,
        "connectsVariableToBoth": connects,
        "proposesTest": test,
    }


def _correlation_evidence(text: str, observations: dict[str, bool]) -> list[EvidenceItem]:
    quote = text.strip()[:150]
    return [
        EvidenceItem(
            id="evidence-non-causation",
            kind="strength" if observations["identifiesNonCausation"] else "missing_move",
            label="Identifies non-causation" if observations["identifiesNonCausation"] else "Causal distinction is not yet explicit",
            detail="The explanation separates events moving together from proof that one causes the other." if observations["identifiesNonCausation"] else "Separate an observed association from a causal claim.",
            quote=quote,
            present=observations["identifiesNonCausation"],
        ),
        EvidenceItem(
            id="evidence-third-variable",
            kind="strength" if observations["namesThirdVariable"] and observations["connectsVariableToBoth"] else "missing_move",
            label="Names a third variable" if observations["namesThirdVariable"] else "Third variable is not yet connected",
            detail="The response names an outside factor and links it to both outcomes." if observations["namesThirdVariable"] and observations["connectsVariableToBoth"] else "Practice naming an outside factor and explaining both links.",
            quote=quote,
            present=observations["namesThirdVariable"] and observations["connectsVariableToBoth"],
        ),
        EvidenceItem(
            id="evidence-test",
            kind="strength" if observations["proposesTest"] else "uncertainty",
            label="Evidence plan",
            detail="The response proposes a comparison or test." if observations["proposesTest"] else "Name evidence that could distinguish coincidence from causation.",
            quote=quote,
            present=observations["proposesTest"],
        ),
    ]


def _rubric_observations(context: LearningAgentContext, flags: list[bool]) -> list[RubricObservation]:
    return [
        RubricObservation(
            criterion_id=move,
            result="present" if index < len(flags) and flags[index] else "missing",
            explanation="The deterministic fixture found this required move in the response." if index < len(flags) and flags[index] else "The deterministic fixture did not find this required move in the response.",
        )
        for index, move in enumerate(context.current_mission.required_moves)
    ]


def _goal_language(context: LearningAgentContext) -> tuple[str, str, str, str]:
    goal = context.learning_goal
    if goal is None:
        return context.current_mission.title, "the learner", "the intended outcome", ""
    return (
        goal.topic.strip(),
        goal.audience.strip(),
        goal.outcome.strip(),
        goal.background.strip(),
    )


class MockLearningAgent(LearningAgentPort):
    """Deterministic policy simulator; it is not a model and cannot approve memory."""

    def propose_learning_map(self, input: LearningGoalInput, context: LearningAgentContext) -> MapProposal:
        refs = [f"goal:{slug(input.topic)}"]
        proposal_id = f"map-proposal-{slug(input.topic)}"
        nodes = [
            _node("goal", "goal", input.outcome.strip(), f"The outcome you want while learning {input.topic.strip()}.", .95, refs),
            _node("concept", "concept", input.topic.strip(), "The central idea to understand and explain.", .86, refs),
            _node("skill", "skill", "Make the idea teachable", "Turn the topic into a plain-language explanation for the chosen audience.", .82, refs),
            _node("evidence", "evidence", "Choose an evidence check", "Name an observation, comparison, or source that could strengthen the explanation.", .76, refs),
            _node("practice", "practice", "Practice with an example", "Use a concrete case to reveal what is clear and what is still missing.", .78, refs),
            _node("mission", "mission", f"Teach {input.topic.strip()}", f"A first teach-back for {input.audience.strip()}.", .8, refs),
        ]
        edges = [
            _edge("edge-goal-concept", "goal", "concept", "supports"),
            _edge("edge-concept-skill", "concept", "skill", "leads-to"),
            _edge("edge-skill-practice", "skill", "practice", "tests"),
            _edge("edge-practice-evidence", "practice", "evidence", "evidence-for"),
            _edge("edge-evidence-goal", "evidence", "goal", "supports"),
            _edge("edge-skill-mission", "skill", "mission", "leads-to"),
        ]
        metadata = _metadata(proposal_id, .81, refs)
        starter_mission = _starter_mission(input, context.concept.concept_id)
        learning_map = LearningMap(
            map_id=f"learning-map-{slug(input.topic)}",
            revision=1,
            status="proposed",
            goal=input,
            starter_mission=starter_mission,
            quests=goal_quest_missions(input, context.concept.concept_id, starter_mission),
            nodes=nodes,
            edges=edges,
            metadata=metadata,
        )
        return validate_map_proposal(MapProposal(proposal_id=proposal_id, map=learning_map, status="pending", metadata=metadata))

    def evaluate_teach_back(self, input: SubmitAttemptPayload, context: LearningAgentContext) -> EvaluationProposal:
        proposal_id = f"evaluation-{context.attempt_id or 'draft'}"
        # Correlation is an explicit seeded/replay fixture only. A newly
        # submitted learner goal must use the generic goal-driven evaluator,
        # even when the legacy snapshot concept is still present.
        is_correlation = context.concept.concept_id == CONCEPT_ID and context.learning_goal is None
        if is_correlation:
            observations = _correlation_observations(input.response_text)
            strong = observations["namesThirdVariable"] and observations["connectsVariableToBoth"]
            evidence = _correlation_evidence(input.response_text, observations)
            rubric_observations = _rubric_observations(context, [observations["identifiesNonCausation"], observations["namesThirdVariable"], observations["connectsVariableToBoth"]])
            gap = GapProposal(
                gap_id="gap-missing-third-variable",
                type="missing_third_variable",
                label="Missing third variable",
                plain_language="Name a third factor and connect it to both outcomes before treating the explanation as a durable learning move.",
                confidence="high",
                evidence_event_id=context.attempt_id or "attempt-pending",
                status="HYPOTHESIS",
            )
            evaluation_result = score_teach_back(context.current_mission.required_moves, rubric_observations)
            gap_proposals = build_gap_candidates(
                context.current_mission.required_moves,
                rubric_observations,
                event_id=context.attempt_id or "attempt-pending",
                provider_gap=gap,
            )
            proposal = EvaluationProposal(
                metadata=_metadata(proposal_id, .9, ["fixture:correlation-vs-causation"], [context.attempt_id] if context.attempt_id else []),
                observations=observations,
                rubric_observations=rubric_observations,
                evidence=evidence,
                gap_proposal=gap_proposals[0] if len(gap_proposals) == 1 else None,
                gap_proposals=gap_proposals,
                recommended_action="Confirm the gap wording or add your own connection." if strong else "Review the evidence and decide whether this gap describes your explanation.",
                evaluation_result=evaluation_result,
            )
            return validate_evaluation(proposal)

        text = input.response_text.strip()
        topic, audience, outcome, background = _goal_language(context)
        clear_enough = len(text) >= 42
        has_example = bool(re.search(r"\b(example|for instance|such as|because|case|scenario)\b", text, re.I))
        has_evidence = bool(re.search(r"\b(evidence|test|compare|measure|observe|check|source|data)\b", text, re.I))
        context_hint = f" Starting context: {background}." if background else ""
        evidence = [
            EvidenceItem(
                id="evidence-core-idea",
                kind="strength" if clear_enough else "missing_move",
                label="States a teachable idea" if clear_enough else "Core idea needs more detail",
                detail=(
                    f"The response contains a central idea about {topic} for {audience}."
                    if clear_enough
                    else f"Add one sentence that names the central idea about {topic} in language {audience} can use."
                ),
                quote=text[:150],
                present=clear_enough,
            ),
            EvidenceItem(
                id="evidence-example",
                kind="strength" if has_example else "missing_move",
                label="Uses an example" if has_example else "Example is still missing",
                detail=(
                    f"A concrete {topic} example gives {audience} something observable to inspect."
                    if has_example
                    else f"Add a concrete {topic} example that helps {audience} understand the idea."
                ),
                quote=text[:150],
                present=has_example,
            ),
            EvidenceItem(
                id="evidence-grounding",
                kind="strength" if has_evidence else "uncertainty",
                label="Names an evidence check" if has_evidence else "Evidence check is open",
                detail=(
                    f"The response names a way to inspect whether the explanation supports {outcome}."
                    if has_evidence
                    else f"Name what evidence would strengthen the explanation of {topic} toward {outcome}.{context_hint}"
                ),
                quote=text[:150],
                present=has_evidence,
            ),
        ]
        rubric_observations = _rubric_observations(context, [clear_enough, has_example, has_evidence])
        evaluation_result = score_teach_back(context.current_mission.required_moves, rubric_observations)
        gap_proposals = build_gap_candidates(
            context.current_mission.required_moves,
            rubric_observations,
            event_id=context.attempt_id or "attempt-pending",
            provider_gap=GapProposal(
                gap_id=f"gap-{slug(topic)}",
                type="core_idea_unclear" if not clear_enough else "missing_evidence",
                label="Clarify the core idea" if not clear_enough else "Add an evidence check",
                plain_language=(
                    f"The explanation of {topic} needs one clearer sentence for {audience}."
                    if not clear_enough
                    else f"The explanation of {topic} is understandable, but it needs a concrete example or evidence check before it can support {outcome}."
                ),
                confidence="high" if not clear_enough else "medium",
                evidence_event_id=context.attempt_id or "attempt-pending",
                status="HYPOTHESIS",
            ),
        )
        proposal = EvaluationProposal(
            metadata=_metadata(proposal_id, .74, [f"goal:{slug(topic)}"], [context.attempt_id] if context.attempt_id else []),
            observations={"clearEnough": clear_enough, "hasExample": has_example, "hasEvidence": has_evidence},
            rubric_observations=rubric_observations,
            evidence=evidence,
            gap_proposal=gap_proposals[0] if len(gap_proposals) == 1 else None,
            gap_proposals=gap_proposals,
            recommended_action=(
                f"Confirm the proposed {topic} gap or correct its wording."
                if has_example and has_evidence
                else f"Try one more {topic} example and say what evidence would strengthen the explanation for {audience}."
            ),
            evaluation_result=evaluation_result,
        )
        return validate_evaluation(proposal)

    def propose_next_nodes(self, reason: str, context: LearningAgentContext) -> list[NodeProposal]:
        proposal_id = f"node-proposal-{context.learning_map.map_id}-{context.attempt_id or 'practice'}"
        refs = [f"map:{context.learning_map.map_id}"]
        topic, audience, outcome, _background = _goal_language(context)
        node = LearningMapNode(
            id=f"pending-practice-{context.attempt_id or 'next'}",
            kind="practice",
            label=f"Practice {topic} with a new example",
            detail=reason or f"Use a focused {topic} example to test whether the explanation helps {audience} reach {outcome}.",
            status="pending",
            source="mock-agent",
            confidence=.72,
            source_refs=refs,
        )
        proposal = NodeProposal(
            proposal_id=proposal_id,
            node=node,
            rationale="The recommendation stays inactive until learner approval.",
            metadata=_metadata(proposal_id, .72, refs, [context.attempt_id] if context.attempt_id else []),
        )
        return validate_node_proposals([proposal])
