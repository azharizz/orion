from __future__ import annotations

from typing import Any, Literal

from pydantic import Field

from .models import ContractModel, GapConnection, LearningMapNode

CommandType = Literal[
    "propose-learning-map",
    "approve-learning-map",
    "reject-learning-map",
    "select-quest",
    "select-hypothesis",
    "submit-attempt",
    "decide-gap",
    "request-node-proposals",
    "approve-node-proposal",
    "reject-node-proposal",
    "restart",
    "forget-gap",
]


class CommandRequest(ContractModel):
    command_id: str = Field(min_length=1)
    expected_snapshot_version: int | None = Field(default=None, ge=0)
    type: CommandType
    payload: dict[str, Any] = Field(default_factory=dict)


class ApproveLearningMapPayload(ContractModel):
    proposal_id: str = Field(min_length=1)
    nodes: list[LearningMapNode] = Field(min_length=1)


class ProposalIdPayload(ContractModel):
    proposal_id: str = Field(min_length=1)


class SelectQuestPayload(ContractModel):
    quest_id: str = Field(min_length=1)


class SelectHypothesisPayload(ContractModel):
    candidate_id: str = Field(min_length=1)


class SubmitAttemptPayload(ContractModel):
    response_text: str = Field(min_length=1)
    confidence: int = Field(ge=1, le=5)
    peer_response: str | None = None


class DecideGapPayload(ContractModel):
    decision: Literal["accept", "correct", "defer", "dismiss"]
    corrected_value: str | None = None
    connection: GapConnection | None = None


class ReasonPayload(ContractModel):
    reason: str = ""


class EmptyPayload(ContractModel):
    pass
