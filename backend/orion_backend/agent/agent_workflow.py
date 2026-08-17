"""Inspectable bounded workflow for live agent output.

The graph is intentionally finite: plan, retrieve, generate, validate, and
explain. It has no tool-discovery loop and never performs a durable write. The
optional dependency fallback keeps unit tests useful when only the mock extra
is installed, while live deployments use the actual LangGraph StateGraph.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any, TypedDict

from ..contracts.models import EvaluationProposal, MapProposal, NodeProposal
from .policy import validate_evaluation, validate_map_proposal, validate_node_proposals


class AgentWorkflowState(TypedDict, total=False):
    generator: Callable[[], Any]
    validator: Callable[[Any], Any]
    proposal: Any
    validated: Any
    phase: str


class BoundedAgentWorkflow:
    """Run one fixed proposal workflow and return only policy-validated output."""

    def __init__(self) -> None:
        self._graph = self._build_graph()

    @staticmethod
    def _build_graph() -> Any | None:
        try:
            from langgraph.graph import END, START, StateGraph
        except ImportError:  # pragma: no cover - exercised only without the live extra
            return None

        graph = StateGraph(AgentWorkflowState)

        def plan(state: AgentWorkflowState) -> dict[str, str]:
            return {"phase": "plan"}

        def retrieve(state: AgentWorkflowState) -> dict[str, str]:
            # Retrieval is performed by the bounded agent before invocation.
            # Keeping this explicit node makes the audit sequence inspectable.
            return {"phase": "retrieve"}

        def generate(state: AgentWorkflowState) -> dict[str, Any]:
            return {"phase": "generate", "proposal": state["generator"]()}

        def validate(state: AgentWorkflowState) -> dict[str, Any]:
            return {"phase": "validate", "validated": state["validator"](state["proposal"])}

        def explain(state: AgentWorkflowState) -> dict[str, str]:
            return {"phase": "explain"}

        graph.add_node("plan", plan)
        graph.add_node("retrieve", retrieve)
        graph.add_node("generate", generate)
        graph.add_node("validate", validate)
        graph.add_node("explain", explain)
        graph.add_edge(START, "plan")
        graph.add_edge("plan", "retrieve")
        graph.add_edge("retrieve", "generate")
        graph.add_edge("generate", "validate")
        graph.add_edge("validate", "explain")
        graph.add_edge("explain", END)
        return graph.compile()

    def run(self, generator: Callable[[], Any], validator: Callable[[Any], Any]) -> Any:
        if self._graph is None:
            return validator(generator())
        result = self._graph.invoke({"generator": generator, "validator": validator})
        return result["validated"]

    def validate_map(self, proposal: MapProposal) -> MapProposal:
        return validate_map_proposal(proposal)

    def validate_evaluation(self, proposal: EvaluationProposal) -> EvaluationProposal:
        return validate_evaluation(proposal)

    def validate_nodes(self, proposals: list[NodeProposal]) -> list[NodeProposal]:
        return validate_node_proposals(proposals)
