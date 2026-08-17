from __future__ import annotations

import asyncio
import os

import pytest

from orion_backend.infrastructure.mcp import CockroachManagedMcpClient
from orion_backend.ports import McpRetrievalRequest


def test_managed_mcp_read_only_retrieval() -> None:
    if os.getenv("RUN_ORION_MCP") != "1":
        pytest.skip("set RUN_ORION_MCP=1 to enable Managed MCP integration tests")
    endpoint = os.getenv("COCKROACH_MCP_URL")
    cluster_id = os.getenv("COCKROACH_MCP_CLUSTER_ID")
    token = os.getenv("COCKROACH_MCP_TOKEN")
    tool_name = os.getenv("MCP_TEST_TOOL", "search_approved_memory")
    if not endpoint or not cluster_id or not token:
        pytest.skip("COCKROACH_MCP_URL, COCKROACH_MCP_CLUSTER_ID, and COCKROACH_MCP_TOKEN are required")
    result = asyncio.run(
        CockroachManagedMcpClient(endpoint, token, cluster_id=cluster_id).retrieve(
            McpRetrievalRequest(
                tool_name=tool_name,
                learner_id=os.getenv("MCP_TEST_LEARNER_ID", "integration-learner"),
                concept_id=os.getenv("MCP_TEST_CONCEPT_ID", "integration-concept"),
            )
        )
    )
    assert result.structured
