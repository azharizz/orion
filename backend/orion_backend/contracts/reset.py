"""Contracts for the destructive, session-scoped learner reset boundary."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from pydantic import Field

from .models import ContractModel


@dataclass(frozen=True, slots=True)
class LearnerEraseResult:
    """Internal result returned after the erase transaction completes."""

    deleted_artifact_count: int


class LearnerEraseResponse(ContractModel):
    """Public response; it never returns learner or session identifiers."""

    status: Literal["erased"] = "erased"
    next_session_required: bool = True
    deleted_artifact_count: int = Field(ge=0)
