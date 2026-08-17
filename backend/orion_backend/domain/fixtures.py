from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from typing import Literal

from ..contracts.models import (
    AgentProposalMetadata,
    Concept,
    Intervention,
    LearningGoalInput,
    LearningMap,
    MemoryTrace,
    Mission,
    ModeInfo,
    OperationStatus,
    QuestMission,
    ToolCall,
)

MOCK_TIME = "2026-08-11T13:37:00.000Z"
LEARNER_ID = "learner-demo-001"
CONCEPT_ID = "correlation_vs_causation"

CONCEPT = Concept(
    concept_id=CONCEPT_ID,
    title="Correlation versus causation",
    family="Scientific reasoning",
    description="Learn to separate two events moving together from evidence that one event causes the other.",
    source_note="Self-authored deterministic fixture; no external learner data is used.",
    rubric_version="correlation-rubric-v1",
    allowed_moves=[
        "identify that correlation does not prove causation",
        "name a plausible third variable",
        "explain how the third variable affects both events",
        "state what evidence would distinguish coincidence from causation",
    ],
)

INITIAL_MISSION = Mission(
    mission_id="mission-ice-cream-v1",
    concept_id=CONCEPT_ID,
    kind="initial",
    title="Teach the summer coincidence",
    prompt="Ice-cream sales and drowning incidents both increase during summer. Teach a new learner why this does not prove that ice cream causes drowning.",
    audience="skeptical_novice",
    audience_label="A skeptical new learner",
    time_limit_seconds=60,
    required_moves=[
        "say why correlation is not proof of causation",
        "name a third variable",
        "explain how it affects both events",
    ],
    scaffold="Start with what the two events have in common, then ask what else changes in summer.",
    changed_fields=[],
)

ADAPTED_MISSION = Mission(
    mission_id="mission-umbrella-v2",
    concept_id=CONCEPT_ID,
    kind="counterexample",
    title="Name the missing link",
    prompt="Umbrella purchases and traffic accidents both rise on rainy days. What third factor explains both, and what evidence would distinguish coincidence from causation?",
    audience="skeptical_novice",
    audience_label="A skeptical new learner",
    time_limit_seconds=60,
    required_moves=[
        "name a third variable",
        "explain how it affects both events",
        "state what evidence would change the conclusion",
    ],
    scaffold="Orion remembers the missing third variable. Start by naming a weather-related factor, then connect both outcomes to it.",
    changed_fields=["scenario", "required move", "scaffold", "peer challenge"],
    memory_reason="Your confirmed explanation gap changed the next practice context.",
    source_event_id="attempt-001",
)

REPAIRED_MISSION = Mission(
    mission_id="mission-rainfall-v3",
    concept_id=CONCEPT_ID,
    kind="transfer",
    title="Transfer the repair",
    prompt="After rain, both soup sales and bus delays increase. Teach how a third factor could explain both, and say what evidence you would look for before claiming soup causes delays.",
    audience="professional_peer",
    audience_label="A colleague who wants the evidence",
    time_limit_seconds=60,
    required_moves=[
        "name a third variable",
        "connect it to both events",
        "suggest a way to test the claim",
    ],
    scaffold="The third-variable move is now familiar. Focus on transfer and evidence.",
    changed_fields=["scenario", "audience", "scaffold"],
    memory_reason="Your later response showed the targeted third-variable move, so scaffolding is lighter.",
    source_event_id="attempt-002",
)

DEFAULT_GOAL = LearningGoalInput(
    display_name="Demo learner",
    topic="Your learning topic",
    outcome="explain the central idea clearly",
    audience="a curious new learner",
    background="",
)

ONBOARDING_CONCEPT = Concept(
    concept_id="concept-onboarding",
    title="Choose your learning topic",
    family="Learner-defined topic",
    description="Choose a topic, outcome, audience, and starting context to open a goal-specific constellation.",
    source_note="Onboarding placeholder; no seeded example is used.",
    rubric_version="onboarding-v1",
    allowed_moves=[],
)

ONBOARDING_MISSION = Mission(
    mission_id="mission-onboarding-topic",
    concept_id="concept-onboarding",
    kind="initial",
    title="Choose your first learning signal",
    prompt="Set a topic, desired outcome, audience, and optional starting context to generate your first goal-specific mission.",
    audience="new_learner",
    audience_label="A new learner",
    time_limit_seconds=60,
    required_moves=[],
    scaffold="Your registration details shape the mission, evidence checks, and future Passport.",
    changed_fields=[],
)


def empty_metadata(mode: str = "mock") -> AgentProposalMetadata:
    return AgentProposalMetadata(
        proposal_id="map-none",
        mode=mode,  # type: ignore[arg-type]
        source_refs=[],
        source_event_ids=[],
        confidence=0,
        approval_state="rejected",
        source="learner",
        agent_version="none",
        rubric_version="goal-map-rubric-v1",
    )


def empty_learning_map(mode: str = "mock") -> LearningMap:
    return LearningMap(
        map_id="learning-map-empty",
        revision=0,
        status="none",
        goal=DEFAULT_GOAL,
        starter_mission=ONBOARDING_MISSION if mode in {"mock", "live"} else INITIAL_MISSION,
        quests=[],
        nodes=[],
        edges=[],
        metadata=empty_metadata(mode),
    )


def mode_info(mode: str = "mock") -> ModeInfo:
    is_live = mode == "live"
    return ModeInfo(
        mode=mode,  # type: ignore[arg-type]
        label="BACKEND LIVE" if is_live else "BACKEND MOCK",
        description=(
            "FastAPI live providers with bounded proposals and learner approval."
            if is_live
            else "Deterministic FastAPI mock. Providers are not contacted and proposals never approve memory automatically."
        ),
        scenario="baseline",
        source="backend",
    )


def blank_trace(mode: str = "mock") -> MemoryTrace:
    is_live = mode == "live"
    return MemoryTrace(
        trace_id="trace-start-live" if is_live else "trace-start-001",
        retrieved_at=(datetime.now(UTC).isoformat().replace("+00:00", "Z") if is_live else MOCK_TIME),
        source="none",
        relational_lookup=(
            "No confirmed learning gap selected; live Managed MCP retrieval has not run."
            if is_live
            else "No confirmed learning gap selected yet."
        ),
        vector_lookup=(
            "No confirmed learning gap selected; live Cockroach vector retrieval has not run."
            if is_live
            else "Waiting for a confirmed explanation gap."
        ),
        tool_calls=[
            ToolCall(
                name="CockroachDB Managed MCP",
                status="skipped",
                detail=(
                    "No confirmed gap yet; live read-only retrieval is deferred."
                    if is_live
                    else "Mock mode: no MCP request was made."
                ),
            ),
            ToolCall(
                name="Distributed Vector Index",
                status="skipped",
                detail=(
                    "No confirmed gap yet; live vector retrieval is deferred."
                    if is_live
                    else "Mock mode: no external vector index was queried."
                ),
            ),
        ],
        candidates=[],
    )


def intervention_for(
    memory_state: str,
    goal: LearningGoalInput | None = None,
    gap_id: str | None = None,
) -> Intervention:
    if goal is not None:
        topic = compact_text(goal.topic)
        outcome = compact_text(goal.outcome)
        audience = compact_text(goal.audience)
        background = compact_text(goal.background, limit=180)
        repaired = memory_state == "repaired"
        active = memory_state in {"confirmed", "repaired"}
        resolved_gap_id = gap_id or f"gap-{slug(topic)}"
        context = f" Start from this context: {background}." if background else ""
        return Intervention(
            intervention_id=f"intervention-{slug(topic)}",
            gap_id=resolved_gap_id,
            type="reduced_scaffold" if repaired else "counterexample_and_peer_question",
            title=(
                f"Transfer {topic} with lighter scaffolding"
                if repaired
                else f"Apply {topic} to a new case"
                if active
                else f"Make {topic} teachable"
            ),
            prompt=(
                f"Use {topic} in a new situation for {audience}. Show how it helps them {outcome}, then name one check that would make the explanation stronger."
                if repaired
                else f"Return to {topic} in a different example for {audience}. Connect the idea to {outcome} and explain what evidence you would inspect.{context}"
                if active
                else f"Explain {topic} to {audience} so they can {outcome}. Use one concrete example and name what you would check next.{context}"
            ),
            peer_question=(
                f"What evidence would convince {audience} that your explanation of {topic} achieves {outcome}?"
                if repaired
                else f"What would you ask or observe to decide whether your explanation of {topic} is strong enough for {audience}?"
            ),
            version="goal-intervention-v1" if not repaired else "goal-intervention-v2",
            outcome="needs_more_practice" if repaired else "helpful" if active else "pending",
        )
    repaired = memory_state == "repaired"
    active = memory_state in {"confirmed", "repaired"}
    return Intervention(
        intervention_id="intervention-001",
        gap_id="gap-missing-third-variable",
        type="reduced_scaffold" if repaired else "counterexample_and_peer_question",
        title="Connect one factor to both outcomes" if active else "Look for what else changed",
        prompt=(
            "Use a new example and connect the same factor to both outcomes."
            if repaired
            else "Name one outside factor and explain how it could affect both outcomes."
        ),
        peer_question="What evidence would change your mind?" if repaired else "What else could explain both events?",
        version="intervention-v1",
        outcome="needs_more_practice" if repaired else "helpful" if active else "pending",
    )


def event_log(has_attempt: bool, memory_state: str, restart_count: int, has_passport: bool) -> list[dict[str, str]]:
    confirmed = memory_state in {"confirmed", "repaired"}
    return [
        {
            "id": "explain",
            "label": "Explain",
            "detail": "Teach-back response captured." if has_attempt else "Waiting for the learner's explanation.",
            "state": "complete" if has_attempt else "current",
        },
        {
            "id": "confirm",
            "label": "Confirm",
            "detail": "Learner-controlled gap decision recorded." if confirmed else "Review the evidence and decide what to remember.",
            "state": "complete" if confirmed else "current" if has_attempt else "upcoming",
        },
        {
            "id": "persist",
            "label": "Persist",
            "detail": "Mock Passport manifest created." if has_passport else "Artifact is created after a confirmed gap.",
            "state": "complete" if has_passport else "upcoming",
        },
        {
            "id": "return",
            "label": "Return differently",
            "detail": "Restart boundary completed; mission selected from memory state." if restart_count else "Restart to test whether memory changes the next mission.",
            "state": "complete" if restart_count else "upcoming",
        },
    ]


def artifact_checksum(payload: dict[str, object]) -> str:
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def slug(value: str) -> str:
    normalized = "".join(char.lower() if char.isalnum() else "-" for char in value).strip("-")
    return "-".join(part for part in normalized.split("-") if part)[:42] or "learning-goal"


def compact_text(value: str, limit: int = 240) -> str:
    return " ".join(value.strip().split())[:limit]


def concept_for_goal(goal: LearningGoalInput) -> Concept:
    topic = compact_text(goal.topic)
    outcome = compact_text(goal.outcome)
    audience = compact_text(goal.audience)
    background = compact_text(goal.background, limit=180)
    return Concept(
        concept_id=f"concept-goal-{slug(topic)}",
        title=topic,
        family="Learner-defined topic",
        description=f"Build an explanation of {topic} for {audience} that helps them {outcome}.",
        source_note=(
            f"Learner-defined context: {background}"
            if background
            else "Learner-defined topic; no external learner data is used."
        ),
        rubric_version="goal-rubric-v1",
        allowed_moves=goal_required_moves(goal),
    )


def goal_required_moves(goal: LearningGoalInput) -> list[str]:
    topic = compact_text(goal.topic)
    outcome = compact_text(goal.outcome)
    audience = compact_text(goal.audience)
    return [
        f"state the central idea about {topic}",
        f"give one concrete {topic} example for {audience}",
        f"name evidence that would show progress toward {outcome}",
    ]


def initial_mission_for_goal(goal: LearningGoalInput, concept_id: str | None = None) -> Mission:
    topic = compact_text(goal.topic)
    outcome = compact_text(goal.outcome)
    audience = compact_text(goal.audience)
    background = compact_text(goal.background, limit=180)
    return Mission(
        mission_id=f"mission-goal-{slug(topic)}",
        concept_id=concept_id or concept_for_goal(goal).concept_id,
        kind="initial",
        title=f"Teach {topic} clearly",
        prompt=f"Explain {topic} to {audience} so they can {outcome}. Use one concrete example and name what evidence would make your explanation stronger.",
        audience=slug(audience),
        audience_label=audience,
        time_limit_seconds=90,
        required_moves=goal_required_moves(goal),
        scaffold=(
            f"Use this starting context: {background}"
            if background
            else "Start with the simplest explanation you would give to a new learner."
        ),
        changed_fields=[],
    )


def goal_quest_missions(
    goal: LearningGoalInput,
    concept_id: str | None = None,
    _starter_mission: Mission | None = None,
) -> list[QuestMission]:
    """Return three independent goal-specific quest missions.

    The starter argument remains accepted for legacy snapshot hydration, but
    quest content is deliberately rebuilt from the approved goal instead of
    copying provider-generated starter wording.
    """

    topic = compact_text(goal.topic)
    audience = compact_text(goal.audience)
    outcome = compact_text(goal.outcome)
    background = compact_text(goal.background, limit=180)
    resolved_concept_id = concept_id or concept_for_goal(goal).concept_id
    required_moves = goal_required_moves(goal)

    def quest_mission(
        *,
        mission_id: str,
        kind: Literal["initial", "transfer", "counterexample"],
        title: str,
        prompt: str,
        scaffold: str,
        changed_fields: list[str],
    ) -> Mission:
        return Mission(
            mission_id=mission_id,
            concept_id=resolved_concept_id,
            kind=kind,
            title=title,
            prompt=prompt,
            audience=slug(audience),
            audience_label=audience,
            time_limit_seconds=90,
            required_moves=list(required_moves),
            scaffold=scaffold,
            changed_fields=changed_fields,
        )

    return [
        QuestMission(
            quest_id=f"quest-{slug(topic)}-explain",
            label="Explain the idea",
            description=f"Translate {topic} into a clear starting explanation for {audience} that serves {outcome}.",
            mission=quest_mission(
                mission_id=f"mission-goal-{slug(topic)}-explain",
                kind="initial",
                title=f"Explain {topic} for {audience}",
                prompt=f"Teach {topic} to {audience} in plain language. State the central idea, connect it to {outcome}, and give one concrete example.",
                scaffold=(
                    f"Start with the learner's context: {background}. Name the central idea, then connect it to {outcome}."
                    if background
                    else f"Start with the central idea of {topic}, then connect it to {outcome} before adding detail."
                ),
                changed_fields=["quest focus", "plain-language explanation", "goal context"],
            ),
        ),
        QuestMission(
            quest_id=f"quest-{slug(topic)}-example",
            label="Make it concrete",
            description=f"Turn {topic} into a concrete case for {audience}, showing what {outcome} looks like in practice.",
            mission=quest_mission(
                mission_id=f"mission-goal-{slug(topic)}-example",
                kind="transfer",
                title=f"Demonstrate {topic} with a concrete case",
                prompt=f"Give {audience} one concrete example of {topic}. Walk through how the example supports {outcome}, then identify what the example makes easier to understand.",
                scaffold=f"Choose one familiar case, label its parts, and connect each part back to {topic} and {outcome}.",
                changed_fields=["quest focus", "concrete example", "transfer scaffold"],
            ),
        ),
        QuestMission(
            quest_id=f"quest-{slug(topic)}-evidence",
            label="Test with evidence",
            description=f"Test the {topic} explanation with evidence that could support or challenge {outcome} for {audience}.",
            mission=quest_mission(
                mission_id=f"mission-goal-{slug(topic)}-evidence",
                kind="counterexample",
                title=f"Test whether {topic} holds up",
                prompt=f"Design a quick check for your explanation of {topic}: tell {audience} what you would observe, compare, or source to decide whether it supports {outcome}.",
                scaffold=f"Name the {topic} claim, choose a comparison or observation, and say what result would make you keep or revise the explanation.",
                changed_fields=["quest focus", "evidence test", "counterexample scaffold"],
            ),
        ),
    ]


def empty_learning_map_for_goal(goal: LearningGoalInput, mode: str = "mock") -> LearningMap:
    concept = concept_for_goal(goal)
    return empty_learning_map(mode).model_copy(
        update={
            "goal": goal,
            "starter_mission": initial_mission_for_goal(goal, concept.concept_id),
        },
        deep=True,
    )


def adapted_mission_for_goal(goal: LearningGoalInput, concept_id: str | None = None) -> Mission:
    topic = compact_text(goal.topic)
    outcome = compact_text(goal.outcome)
    audience = compact_text(goal.audience)
    background = compact_text(goal.background, limit=180)
    return Mission(
        mission_id=f"mission-goal-{slug(topic)}-adapted",
        concept_id=concept_id or concept_for_goal(goal).concept_id,
        kind="counterexample",
        title=f"Apply {topic} in a new case",
        prompt=f"Use {topic} in a new case for {audience}. Explain what changed, show how the idea helps achieve {outcome}, then name the evidence you would inspect.",
        audience=slug(audience),
        audience_label=audience,
        time_limit_seconds=90,
        required_moves=goal_required_moves(goal),
        scaffold=(
            f"Return to this context and change one detail: {background}"
            if background
            else "Start with the simplest explanation you would give to a new learner."
        ),
        changed_fields=["scenario", "outcome connection", "scaffold"],
        memory_reason=f"Your confirmed explanation gap changed how {topic} is practiced for {audience}.",
        source_event_id="attempt-001",
    )


def repaired_mission_for_goal(goal: LearningGoalInput, concept_id: str | None = None) -> Mission:
    topic = compact_text(goal.topic)
    outcome = compact_text(goal.outcome)
    audience = compact_text(goal.audience)
    return Mission(
        mission_id=f"mission-goal-{slug(topic)}-transfer",
        concept_id=concept_id or concept_for_goal(goal).concept_id,
        kind="transfer",
        title=f"Transfer {topic} to a new situation",
        prompt=f"Teach {topic} to {audience} in a new situation. Connect the idea to {outcome}, then explain how you would test or inspect the result.",
        audience=slug(audience),
        audience_label=audience,
        time_limit_seconds=90,
        required_moves=goal_required_moves(goal),
        scaffold=f"The core idea is familiar now. Focus on transfer: show how it supports {outcome} without repeating the original example.",
        changed_fields=["scenario", "audience", "evidence move"],
        memory_reason=f"Your later response showed a stronger {topic} explanation, so this transfer mission uses lighter scaffolding.",
        source_event_id="attempt-002",
    )


def retrieval_trace(
    learner_id: str,
    gap_id: str,
    embedding_id: str,
    event_id: str,
    summary: str,
    status: str,
    concept_id: str = CONCEPT_ID,
) -> MemoryTrace:
    from ..contracts.models import RetrievalCandidate, RetrievalFilters

    return MemoryTrace(
        trace_id=f"trace-retrieval-{event_id}-001",
        retrieved_at=MOCK_TIME,
        source="local-mock",
        relational_lookup=f"SELECT searchable gap WHERE learner_id = {learner_id} AND concept_id = {concept_id} AND status = {status}",
        vector_lookup=f"DVI cosine search (simulated): {embedding_id} → {summary}",
        tool_calls=[
            ToolCall(
                name="CockroachDB Managed MCP",
                status="simulated",
                detail="Mock mode projected the confirmed gap; no CockroachDB or MCP request was made.",
            ),
            ToolCall(
                name="Distributed Vector Index",
                status="simulated",
                detail="Deterministic mock similarity 0.91; no external vector index was queried.",
            ),
        ],
        candidates=[
            RetrievalCandidate(
                candidate_id="candidate-001",
                event_id=event_id,
                summary=summary,
                similarity=0.91,
                filters=RetrievalFilters(
                    learner_id=learner_id,
                    concept_id=concept_id,
                    status=status,  # type: ignore[arg-type]
                    consent="allowed",
                ),
            )
        ],
        selected_event_id=event_id,
    )


def idle_operation() -> OperationStatus:
    return OperationStatus(state="idle", label="Ready", recoverable=False)
