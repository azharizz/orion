from __future__ import annotations

import asyncio

import pytest

from orion_backend.errors import AdapterValidationError, InfrastructureUnavailableError
from orion_backend.infrastructure.mcp import (
    ALLOWED_RETRIEVAL_TOOLS,
    CockroachManagedMcpClient,
    McpAccessDeniedError,
    McpMalformedResponseError,
    McpThrottledError,
    McpTimeoutError,
    build_retrieval_query,
)
from orion_backend.ports import McpRetrievalRequest


def test_mcp_allowlist_contains_retrieval_only_names() -> None:
    assert "search_approved_memory" in ALLOWED_RETRIEVAL_TOOLS
    assert "delete_memory" not in ALLOWED_RETRIEVAL_TOOLS
    CockroachManagedMcpClient.validate_tool_name("get_current_map_revision")
    with pytest.raises(AdapterValidationError):
        CockroachManagedMcpClient.validate_tool_name("execute_sql")


def test_mcp_without_endpoint_fails_explicitly_without_network() -> None:
    client = CockroachManagedMcpClient(None, None)
    request = McpRetrievalRequest(tool_name="search_approved_memory", learner_id="learner-1")
    with pytest.raises(InfrastructureUnavailableError, match="not configured"):
        asyncio.run(client.retrieve(request))


def test_mcp_timeout_is_one_aggregate_budget(monkeypatch: pytest.MonkeyPatch) -> None:
    client = CockroachManagedMcpClient(
        "https://mcp.invalid",
        "token",
        timeout_seconds=0.01,
    )

    async def slow_retrieval(**_kwargs: object) -> object:
        await asyncio.sleep(1)
        return object()

    monkeypatch.setattr(client, "_retrieve_once", slow_retrieval)
    request = McpRetrievalRequest(tool_name="search_approved_memory", learner_id="learner-1")

    with pytest.raises(McpTimeoutError):
        asyncio.run(client.retrieve(request))


def test_mcp_select_query_targets_default_database() -> None:
    client = CockroachManagedMcpClient(None, None)

    assert client._select_query_arguments("SELECT 1") == {
        "database": "orion",
        "query": "SELECT 1",
    }


def test_domain_retrieval_maps_to_fixed_select_query() -> None:
    request = McpRetrievalRequest(
        tool_name="search_approved_memory",
        learner_id="learner-'1",
        concept_id="concept-1",
        limit=8,
    )
    query = build_retrieval_query(request)

    assert "SELECT" in query
    assert "FROM orion.learning_gap" in query
    assert "gap.learner_id = 'learner-''1'" in query
    assert "gap.searchable = true" in query
    assert "LIMIT 8" in query
    assert "INSERT" not in query.upper()
    assert "DELETE" not in query.upper()


def test_mcp_parses_rows_and_reports_provider_tool() -> None:
    result = CockroachManagedMcpClient._parse_result(
        "search_approved_memory",
        type(
            "McpResult",
            (),
            {"structured_content": {"columns": ["gap_id", "gap_status"], "rows": [["gap-1", "CONFIRMED"]], "provenance": {}}},
        )(),
    )

    assert result.records == (({"gap_id": "gap-1", "gap_status": "CONFIRMED"}),)
    assert result.provider_tool_name == "select_query"


def test_mcp_parse_rejects_unstructured_or_ambiguous_rows() -> None:
    with pytest.raises(McpMalformedResponseError, match="records or rows"):
        CockroachManagedMcpClient._parse_result(
            "search_approved_memory",
            type("McpResult", (), {"structured_content": {"ok": True}})(),
        )
    with pytest.raises(McpMalformedResponseError, match="objects or arrays"):
        CockroachManagedMcpClient._parse_result(
            "search_approved_memory",
            type(
                "McpResult",
                (),
                {"structured_content": {"rows": ["not-a-row"]}},
            )(),
        )


@pytest.mark.parametrize(
    ("error", "error_type"),
    [
        (PermissionError("403 forbidden"), McpAccessDeniedError),
        (RuntimeError("429 throttled"), McpThrottledError),
        (TimeoutError("timeout"), McpTimeoutError),
    ],
)
def test_mcp_provider_failures_are_typed(error: BaseException, error_type: type[Exception]) -> None:
    from orion_backend.infrastructure.mcp.client import _classify_mcp_error

    with pytest.raises(error_type):
        raise _classify_mcp_error(error)
