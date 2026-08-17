from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol

from ..contracts.commands import SubmitAttemptPayload
from ..contracts.models import (
    Concept,
    EvaluationProposal,
    LearningGoalInput,
    LearningMap,
    MapProposal,
    Mission,
    NodeProposal,
)


@dataclass(frozen=True)
class LearningAgentContext:
    learner_id: str
    session_id: str
    concept: Concept
    current_mission: Mission
    learning_map: LearningMap
    learning_goal: LearningGoalInput | None = None
    attempt_id: str | None = None
    has_searchable_memory: bool = False


class LearningAgentPort(Protocol):
    def propose_learning_map(self, input: LearningGoalInput, context: LearningAgentContext) -> MapProposal:
        ...

    def evaluate_teach_back(self, input: SubmitAttemptPayload, context: LearningAgentContext) -> EvaluationProposal:
        ...

    def propose_next_nodes(self, reason: str, context: LearningAgentContext) -> list[NodeProposal]:
        ...
