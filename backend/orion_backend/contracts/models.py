from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


def to_camel(value: str) -> str:
    head, *tail = value.split("_")
    return head + "".join(part[:1].upper() + part[1:] for part in tail)


class ContractModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        extra="forbid",
        validate_assignment=True,
    )


RuntimeMode = Literal["replay", "mock", "live"]
ReplayScenario = Literal[
    "baseline",
    "memory-present",
    "repaired",
    "dismissed",
    "counterfactual",
    "artifact-failure",
    "large-galaxy",
]
GapStatus = Literal[
    "OBSERVED",
    "HYPOTHESIS",
    "CONFIRMED",
    "REPAIRED",
    "DISMISSED",
    "STALE",
    "FORGOTTEN",
]
GapDecision = Literal["accept", "correct", "defer", "dismiss"]
EvidenceKind = Literal["strength", "missing_move", "uncertainty"]
AgentMode = Literal["mock", "live"]
LearningMapStatus = Literal["none", "proposed", "approved"]
ProposalApprovalState = Literal["pending", "approved", "rejected"]
LearningMapNodeKind = Literal[
    "goal",
    "concept",
    "skill",
    "practice",
    "evidence",
    "mission",
    "gap",
    "artifact",
]
LearningMapNodeStatus = Literal["proposed", "approved", "pending", "rejected"]
LearningMapSource = Literal["learner", "mock-agent", "live-agent", "document"]
Relationship = Literal[
    "supports",
    "prerequisite",
    "tests",
    "evidence-for",
    "leads-to",
    "repairs",
]


class ModeInfo(ContractModel):
    mode: RuntimeMode
    label: str
    description: str
    scenario: ReplayScenario = "baseline"
    source: Literal["fixture", "local-storage", "backend"]


class Concept(ContractModel):
    concept_id: str
    title: str
    family: str
    description: str
    source_note: str
    rubric_version: str
    allowed_moves: list[str]


class Mission(ContractModel):
    mission_id: str
    concept_id: str
    kind: Literal["initial", "transfer", "counterexample"]
    title: str
    prompt: str
    audience: str
    audience_label: str
    time_limit_seconds: int = Field(gt=0)
    required_moves: list[str]
    scaffold: str
    changed_fields: list[str]
    memory_reason: str | None = None
    source_event_id: str | None = None


class QuestMission(ContractModel):
    quest_id: str
    label: str
    description: str
    mission: Mission


def _quest_payload_matches(value: Any, expected: list[QuestMission]) -> bool:
    if not isinstance(value, list) or len(value) != len(expected):
        return False
    try:
        actual = [item if isinstance(item, QuestMission) else QuestMission.model_validate(item) for item in value]
    except (TypeError, ValueError):
        return False
    return actual == expected


class EvidenceItem(ContractModel):
    id: str
    kind: EvidenceKind
    label: str
    detail: str
    quote: str | None = None
    present: bool


class GapProposal(ContractModel):
    gap_id: str
    type: Literal[
        "missing_third_variable",
        "causal_link_not_explained",
        "transfer_not_attempted",
        "missing_evidence",
        "core_idea_unclear",
    ]
    label: str
    plain_language: str
    confidence: Literal["low", "medium", "high"]
    evidence_event_id: str
    status: GapStatus


class GapCandidate(GapProposal):
    """A rubric-scoped gap proposal awaiting learner selection.

    ``GapProposal`` remains the compatibility shape used by ``active_gap`` and
    older snapshots. Candidate-only metadata is additive and lets the frontend
    distinguish independent unresolved rubric moves without treating any of
    them as active memory.
    """

    candidate_id: str = Field(min_length=1)
    criterion_id: str = Field(min_length=1)
    rationale: str = Field(min_length=1)


class GapConnection(ContractModel):
    evidence_ids: list[str] = Field(min_length=1)
    relationship: str = Field(min_length=1)
    explanation: str = Field(min_length=1)


class Attempt(ContractModel):
    event_id: str
    session_id: str
    learner_id: str
    concept_id: str
    mission_id: str
    prompt_version: str
    response_text: str
    confidence: int = Field(ge=1, le=5)
    created_at: str
    observations: dict[str, bool]
    evidence: list[EvidenceItem]
    # Accepted teach-backs intentionally do not create a practice gap.
    gap_proposal: GapProposal | None = None
    gap_proposals: list[GapCandidate] = Field(default_factory=list)
    peer_question: str
    peer_response: str | None = None


class GapRecord(GapProposal):
    first_observed_at: str
    last_observed_at: str
    corrected_value: str | None = None
    connection: GapConnection | None = None
    intervention_id: str
    embedding_id: str
    searchable: bool


class Intervention(ContractModel):
    intervention_id: str
    gap_id: str
    type: Literal["counterexample_and_peer_question", "transfer_prompt", "reduced_scaffold"]
    title: str
    prompt: str
    peer_question: str
    version: str
    outcome: Literal["pending", "helpful", "needs_more_practice"]


class RetrievalFilters(ContractModel):
    learner_id: str
    concept_id: str
    status: GapStatus
    consent: Literal["allowed", "blocked"]


class RetrievalCandidate(ContractModel):
    candidate_id: str
    event_id: str
    summary: str
    similarity: float
    filters: RetrievalFilters


class ToolCall(ContractModel):
    name: str
    status: Literal["simulated", "complete", "skipped"]
    detail: str


class MemoryTrace(ContractModel):
    trace_id: str
    retrieved_at: str
    source: Literal["cockroachdb-managed-mcp", "local-replay", "local-mock", "none"]
    relational_lookup: str
    vector_lookup: str
    tool_calls: list[ToolCall]
    candidates: list[RetrievalCandidate]
    selected_event_id: str | None = None


class ArtifactManifest(ContractModel):
    passport_version: int = Field(gt=0)
    artifact_id: str
    source_event_ids: list[str]
    s3_key: str
    version_id: str
    checksum: str
    created_at: str
    status: Literal["created", "pending", "failed"]
    storage_label: Literal[
        "S3 artifact layer (simulated)",
        "LocalStack artifact layer",
        "S3 artifact layer",
    ]
    failure_message: str | None = None


class Passport(ContractModel):
    manifest: ArtifactManifest
    title: str
    summary: str
    mission: Mission
    evidence: list[EvidenceItem]
    gap: GapProposal
    intervention: Intervention
    learner_takeaway: str


class OperationStatus(ContractModel):
    state: Literal["idle", "pending", "success", "error"]
    label: str
    detail: str | None = None
    # None preserves compatibility with snapshots persisted before this field
    # existed. New domain errors and successful operations set it explicitly.
    recoverable: bool | None = None
    # Live teach-back evaluation is a durable backend job. These fields are
    # omitted for ordinary synchronous commands and older snapshots.
    job_id: str | None = Field(default=None, min_length=1)
    poll_after_ms: int | None = Field(default=None, gt=0)


class CounterfactualResult(ContractModel):
    same_seed: str
    memory_available: bool
    memory_present: Mission
    memory_deleted: Mission
    deleted_records: list[str]
    projection_rebuilt: bool
    conclusion: str


class LearningGoalInput(ContractModel):
    # Empty is accepted only for backward-compatible snapshot replay. The
    # application service rejects an empty name on a new map command.
    display_name: str = Field(default="", max_length=48)
    topic: str = Field(min_length=1)
    outcome: str = Field(min_length=1)
    audience: str = Field(min_length=1)
    background: str = ""


class LearnerProfile(ContractModel):
    display_name: str = Field(min_length=1, max_length=48)


class AgentProviderTrace(ContractModel):
    provider: Literal["bedrock", "bedrock-runtime", "openrouter", "openai-compatible"]
    model_id: str
    region: str
    request_id: str | None = None
    latency_ms: int = Field(ge=0)


class AgentProposalMetadata(ContractModel):
    proposal_id: str
    mode: AgentMode
    source_refs: list[str]
    source_event_ids: list[str]
    confidence: float = Field(ge=0, le=1)
    approval_state: ProposalApprovalState
    source: LearningMapSource
    agent_version: str
    rubric_version: str
    provider: Literal["bedrock", "bedrock-runtime", "openrouter", "openai-compatible"] | None = None
    model_id: str | None = None
    region: str | None = None
    request_id: str | None = None
    latency_ms: int | None = Field(default=None, ge=0)


class LearningMapNode(ContractModel):
    id: str
    kind: LearningMapNodeKind
    label: str
    detail: str
    status: LearningMapNodeStatus
    source: LearningMapSource
    confidence: float = Field(ge=0, le=1)
    source_refs: list[str]


class LearningMapEdge(ContractModel):
    id: str
    from_: str = Field(alias="from")
    to: str
    relation: Relationship
    status: Literal["proposed", "approved"]


class LearningMap(ContractModel):
    map_id: str
    revision: int = Field(ge=0)
    status: LearningMapStatus
    goal: LearningGoalInput
    starter_mission: Mission
    quests: list[QuestMission] = Field(default_factory=list)
    nodes: list[LearningMapNode]
    edges: list[LearningMapEdge]
    metadata: AgentProposalMetadata

    @model_validator(mode="before")
    @classmethod
    def hydrate_legacy_quests(cls, value: Any) -> Any:
        """Derive quests for snapshots written before the quest contract existed.

        This is intentionally a before-validator: returning a copied model from
        an after-validator is not supported by Pydantic's ``__init__`` path and
        can silently discard the derived value.
        """
        if isinstance(value, cls) or not isinstance(value, dict):
            return value
        status = value.get("status")
        quests = value.get("quests")
        if status == "none":
            return value
        goal_value = value.get("goal")
        starter_value = value.get("starter_mission", value.get("starterMission"))
        if goal_value is None or starter_value is None:
            return value
        from ..domain.fixtures import goal_quest_missions

        goal = goal_value if isinstance(goal_value, LearningGoalInput) else LearningGoalInput.model_validate(goal_value)
        starter = starter_value if isinstance(starter_value, Mission) else Mission.model_validate(starter_value)
        expected = goal_quest_missions(goal, starter.concept_id, starter)
        if _quest_payload_matches(quests, expected):
            return value
        hydrated = dict(value)
        hydrated["quests"] = [item.model_dump() for item in expected]
        return hydrated


class MapProposal(ContractModel):
    proposal_id: str
    map: LearningMap
    status: ProposalApprovalState
    metadata: AgentProposalMetadata


class RubricObservation(ContractModel):
    criterion_id: str
    result: Literal["present", "partial", "missing", "uncertain"]
    evidence_ids: list[str] = Field(default_factory=list)
    explanation: str


class TeachBackResult(ContractModel):
    score_percent: int = Field(ge=0, le=100)
    status: Literal["accepted", "needs_revision", "uncertain"]
    summary: str = Field(min_length=1)
    next_move: str | None = None


class EvaluationProposal(ContractModel):
    metadata: AgentProposalMetadata
    observations: dict[str, bool]
    rubric_observations: list[RubricObservation] = Field(default_factory=list)
    evidence: list[EvidenceItem]
    gap_proposal: GapProposal | None = None
    # Candidate proposals remain review-only until select-hypothesis creates
    # the singular active_gap projection.
    gap_proposals: list[GapCandidate] = Field(default_factory=list)
    selected_candidate_id: str | None = None
    recommended_action: str
    # Optional so snapshots created before AIR-294 remain readable. New agent
    # evaluations receive this value from the deterministic scorer.
    evaluation_result: TeachBackResult | None = Field(default=None, alias="evaluationResult")


class NodeProposal(ContractModel):
    proposal_id: str
    node: LearningMapNode
    rationale: str
    metadata: AgentProposalMetadata


class Snapshot(ContractModel):
    mode: ModeInfo
    concept: Concept
    current_mission: Mission
    default_mission: Mission
    adapted_mission: Mission
    session_id: str
    learner_id: str
    restart_count: int = Field(ge=0)
    snapshot_version: int = Field(default=0, ge=0)
    learner_profile: LearnerProfile | None = None
    learning_goal: LearningGoalInput | None = None
    learning_map: LearningMap
    active_quest_id: str | None = None
    map_proposal: MapProposal | None = None
    evaluation_proposal: EvaluationProposal | None = None
    node_proposals: list[NodeProposal]
    agent_mode: AgentMode
    attempt: Attempt | None = None
    active_gap: GapRecord | None = None
    memory_trace: MemoryTrace
    intervention: Intervention
    passport: Passport | None = None
    operation: OperationStatus
    memory_state: Literal["none", "hypothesis", "confirmed", "repaired", "dismissed", "forgotten"]
    event_log: list[dict[str, str]]

    @model_validator(mode="before")
    @classmethod
    def hydrate_legacy_active_quest(cls, value: Any) -> Any:
        if isinstance(value, cls) or not isinstance(value, dict):
            return value
        map_value = value.get("learning_map", value.get("learningMap"))
        if not isinstance(map_value, dict) or map_value.get("status") != "approved":
            return value

        map_payload = dict(map_value)
        quests = map_payload.get("quests")
        map_changed = False
        goal_value = map_payload.get("goal")
        starter_value = map_payload.get("starter_mission", map_payload.get("starterMission"))
        if goal_value is not None and starter_value is not None:
            from ..domain.fixtures import goal_quest_missions

            goal = goal_value if isinstance(goal_value, LearningGoalInput) else LearningGoalInput.model_validate(goal_value)
            starter = starter_value if isinstance(starter_value, Mission) else Mission.model_validate(starter_value)
            expected = goal_quest_missions(goal, starter.concept_id, starter)
            if not _quest_payload_matches(quests, expected):
                quests = [item.model_dump() for item in expected]
                map_payload["quests"] = quests
                map_changed = True
        if not quests:
            return value

        active = value.get("active_quest_id", value.get("activeQuestId"))
        quest_ids = {
            item.quest_id if isinstance(item, QuestMission) else item.get("questId", item.get("quest_id"))
            for item in quests
            if isinstance(item, (QuestMission, dict))
        }
        if active in quest_ids and not map_changed:
            return value
        if active in quest_ids:
            map_key = "learning_map" if "learning_map" in value else "learningMap"
            hydrated = dict(value)
            hydrated[map_key] = map_payload
            return hydrated
        current_value = value.get("current_mission", value.get("currentMission"))
        current_id = current_value.mission_id if isinstance(current_value, Mission) else current_value.get("missionId", current_value.get("mission_id")) if isinstance(current_value, dict) else None
        selected = next(
            (
                item.quest_id if isinstance(item, QuestMission) else item.get("questId", item.get("quest_id"))
                for item in quests
                if (item.mission.mission_id if isinstance(item, QuestMission) else (item.get("mission", {}).get("missionId", item.get("mission", {}).get("mission_id")) if isinstance(item, dict) else None)) == current_id
            ),
            quests[0].quest_id if isinstance(quests[0], QuestMission) else quests[0].get("questId", quests[0].get("quest_id")),
        )
        hydrated = dict(value)
        map_key = "learning_map" if "learning_map" in value else "learningMap"
        active_key = "active_quest_id" if "active_quest_id" in value else "activeQuestId"
        hydrated[map_key] = map_payload
        hydrated[active_key] = selected
        return hydrated


class RuntimeStatus(ContractModel):
    data_mode: Literal["mock", "live"]
    agent_mode: Literal["mock", "live", "unavailable"]
    database_mode: Literal["mock", "cockroach", "unavailable"]
    vector_mode: Literal["simulated", "cockroach", "unavailable"]
    mcp_mode: Literal["simulated", "available", "unavailable"]
    artifact_mode: Literal["mock", "localstack", "s3", "unavailable"]
    inference_provider: Literal["bedrock", "bedrock-runtime", "openrouter", "openai-compatible", "mock"] | None = None
    model_id: str | None = None
    fallback_model_id: str | None = None
    region: str | None = None
    session_mode: Literal["local", "signed"] | None = None


class SessionGrant(ContractModel):
    session_id: str
    session_token: str
    expires_at: str


class HealthStatus(ContractModel):
    status: Literal["ok"] = "ok"
    service: str = "orion-backend"


def model_payload(value: BaseModel) -> dict[str, Any]:
    payload = value.model_dump(by_alias=True, exclude_none=True)
    evaluation_result = payload.get("evaluationResult")
    if isinstance(evaluation_result, dict):
        # Keep the nullable public field present even though the shared payload
        # serializer omits unrelated optional values.
        evaluation_result.setdefault("nextMove", None)
    return payload
