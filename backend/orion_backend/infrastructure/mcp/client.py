"""Official Cockroach Cloud MCP adapter restricted to fixed SELECT retrieval."""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import Mapping
from typing import Any

from ...errors import AdapterValidationError, ConfigurationError, InfrastructureUnavailableError
from ...ports import McpRetrievalRequest, McpRetrievalResult

ALLOWED_RETRIEVAL_TOOLS = frozenset(
    {
        "get_current_learning_context",
        "search_approved_memory",
        "get_memory_provenance",
        "get_current_map_revision",
    }
)
COCKROACH_READ_ONLY_TOOL = "select_query"
SCHEMA_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


class ManagedMcpUnavailableError(InfrastructureUnavailableError):
    """Base class for explicit CockroachDB Managed MCP failures."""


class McpAccessDeniedError(ManagedMcpUnavailableError):
    """The Managed MCP endpoint rejected the server-side credential."""


class McpThrottledError(ManagedMcpUnavailableError):
    """The Managed MCP endpoint throttled a retrieval request."""


class McpTimeoutError(ManagedMcpUnavailableError):
    """Managed MCP initialization or retrieval exceeded its timeout."""


class McpMalformedResponseError(ManagedMcpUnavailableError):
    """Managed MCP returned a response outside the structured read contract."""


def _schema_identifier(value: str) -> str:
    if not value or SCHEMA_RE.fullmatch(value) is None:
        raise ConfigurationError("MCP schema must be a simple SQL identifier")
    return value


def _sql_literal(value: str) -> str:
    """Encode a value as a SQL string literal for a fixed MCP SELECT."""

    return "'" + value.replace("'", "''") + "'"


def _bounded_limit(value: int) -> int:
    if not 1 <= value <= 100:
        raise AdapterValidationError("MCP retrieval limit must be between 1 and 100")
    return value


def build_retrieval_query(request: McpRetrievalRequest, *, schema: str = "orion") -> str:
    """Build one fixed read-only query for Cockroach Cloud's select_query tool."""

    schema = _schema_identifier(schema)
    learner_id = _sql_literal(request.learner_id)
    limit = _bounded_limit(request.limit)
    if request.tool_name == "get_current_learning_context":
        return f"""
SELECT
    'map_node' AS record_type,
    revision.map_id,
    revision.revision,
    revision.status AS map_status,
    node.node_id,
    node.kind,
    node.label,
    node.detail,
    node.status AS node_status
FROM {schema}.learning_map_revision AS revision
JOIN {schema}.learning_goal AS goal
  ON goal.goal_id = revision.goal_id
JOIN {schema}.learning_map_node AS node
  ON node.map_id = revision.map_id AND node.revision = revision.revision
WHERE goal.learner_id = {learner_id}
  AND revision.status = 'approved'
ORDER BY revision.revision DESC, node.node_id
LIMIT {limit}
""".strip()

    if request.tool_name == "get_current_map_revision":
        return f"""
SELECT
    'map_revision' AS record_type,
    revision.map_id,
    revision.revision,
    revision.status,
    revision.proposal_id,
    revision.metadata
FROM {schema}.learning_map_revision AS revision
JOIN {schema}.learning_goal AS goal ON goal.goal_id = revision.goal_id
WHERE goal.learner_id = {learner_id}
ORDER BY revision.revision DESC
LIMIT 1
""".strip()

    concept_clause = ""
    if request.concept_id:
        concept_clause = f"\n  AND gap.concept_id = {_sql_literal(request.concept_id)}"
    statuses = ", ".join(_sql_literal(status) for status in request.allowed_statuses)
    if request.tool_name == "search_approved_memory":
        return f"""
SELECT
    'approved_memory' AS record_type,
    gap.gap_id,
    gap.concept_id,
    gap.source_attempt_id,
    gap.gap_type,
    gap.gap_text,
    gap.corrected_value,
    gap.gap_status,
    gap.searchable,
    gap.created_at
FROM {schema}.learning_gap AS gap
JOIN {schema}.learner AS learner ON learner.learner_id = gap.learner_id
WHERE gap.learner_id = {learner_id}
  AND gap.gap_status IN ({statuses})
  AND gap.searchable = true
  AND gap.tombstoned_at IS NULL
  AND learner.consent_status = 'allowed'{concept_clause}
ORDER BY gap.created_at DESC
LIMIT {limit}
""".strip()

    if request.tool_name == "get_memory_provenance":
        return f"""
SELECT
    'memory_provenance' AS record_type,
    gap.gap_id,
    gap.source_attempt_id,
    attempt.attempt_id,
    attempt.mission_id,
    attempt.prompt_version,
    attempt.created_at AS attempt_created_at,
    gap.gap_status,
    gap.created_at AS gap_created_at
FROM {schema}.learning_gap AS gap
JOIN {schema}.teach_back_attempt AS attempt ON attempt.attempt_id = gap.source_attempt_id
JOIN {schema}.learner AS learner ON learner.learner_id = gap.learner_id
WHERE gap.learner_id = {learner_id}
  AND gap.gap_status IN ({statuses})
  AND gap.searchable = true
  AND gap.tombstoned_at IS NULL
  AND learner.consent_status = 'allowed'{concept_clause}
ORDER BY gap.created_at DESC
LIMIT {limit}
""".strip()

    raise AdapterValidationError(f"unsupported MCP retrieval operation: {request.tool_name}")


class CockroachManagedMcpClient:
    """Use the official Python MCP SDK without exposing write tools or SQL input.

    This adapter does not provide a local fake endpoint. If the SDK or a real
    Managed MCP endpoint is absent, it fails explicitly so traces cannot claim
    that CockroachDB MCP was used. Orion domain retrieval names are mapped
    to fixed read-only queries for Cockroach Cloud's ``select_query`` tool.
    """

    def __init__(
        self,
        endpoint_url: str | None,
        token: str | None,
        *,
        cluster_id: str | None = None,
        database: str = "orion",
        schema: str = "orion",
        timeout_seconds: float = 15.0,
    ):
        if timeout_seconds <= 0:
            raise ConfigurationError("MCP timeout must be positive")
        if not database or not database.strip():
            raise ConfigurationError("MCP database must be non-empty")
        self._endpoint_url = endpoint_url
        self._token = token
        self._cluster_id = cluster_id
        self._database = database.strip()
        self._schema = _schema_identifier(schema)
        self._timeout_seconds = timeout_seconds

    @staticmethod
    def validate_tool_name(tool_name: str) -> None:
        if tool_name not in ALLOWED_RETRIEVAL_TOOLS:
            raise AdapterValidationError(
                f"MCP tool is not in the read-only retrieval allowlist: {tool_name}"
            )

    @staticmethod
    def _arguments(request: McpRetrievalRequest) -> dict[str, object]:
        if not request.learner_id:
            raise AdapterValidationError("MCP retrieval requires learner_id")
        _bounded_limit(request.limit)
        arguments: dict[str, object] = {
            "learner_id": request.learner_id,
            "limit": request.limit,
            "allowed_statuses": list(request.allowed_statuses),
        }
        if request.concept_id:
            arguments["concept_id"] = request.concept_id
        return arguments

    def _select_query_arguments(self, query: str) -> dict[str, str]:
        return {"database": self._database, "query": query}

    async def retrieve(self, request: McpRetrievalRequest) -> McpRetrievalResult:
        self.validate_tool_name(request.tool_name)
        self._arguments(request)
        query = build_retrieval_query(request, schema=self._schema)
        if not self._endpoint_url or not self._token:
            raise InfrastructureUnavailableError(
                "CockroachDB Managed MCP endpoint and token are not configured"
            )
        try:
            import httpx
            from mcp import ClientSession
            from mcp.client.streamable_http import streamable_http_client
        except ImportError as exc:  # pragma: no cover - depends on optional SDK install
            raise InfrastructureUnavailableError(
                "the official MCP Python SDK is not installed"
            ) from exc

        headers = {"Authorization": f"Bearer {self._token}"}
        if self._cluster_id:
            headers["mcp-cluster-id"] = self._cluster_id
        result: Any | None = None
        for attempt in range(2):
            try:
                # The timeout is an aggregate budget for the MCP handshake,
                # tool discovery, and read. Applying the same timeout
                # independently to each step can consume three times the
                # Lambda/API budget. Managed MCP occasionally times out during
                # a fresh handshake; one bounded retry handles that transient
                # without turning retrieval into an unbounded loop.
                result = await asyncio.wait_for(
                    self._retrieve_once(
                        httpx=httpx,
                        client_session=ClientSession,
                        streamable_http_client=streamable_http_client,
                        headers=headers,
                        query=query,
                    ),
                    timeout=self._timeout_seconds,
                )
                break
            except InfrastructureUnavailableError as error:
                if attempt == 0 and isinstance(error, (McpTimeoutError, McpThrottledError)):
                    continue
                raise
            except Exception as exc:
                classified = _classify_mcp_error(exc)
                if attempt == 0 and isinstance(classified, (McpTimeoutError, McpThrottledError)):
                    continue
                raise classified from exc
        if result is None:  # pragma: no cover - both loop branches either return or raise
            raise McpTimeoutError("CockroachDB Managed MCP request timed out")
        parsed = self._parse_result(request.tool_name, result)
        provenance = {
            **parsed.provenance,
            "provider": "cockroachdb-managed-mcp",
            "provider_tool": COCKROACH_READ_ONLY_TOOL,
            "access": "read-only",
            "database": self._database,
            "schema": self._schema,
        }
        return McpRetrievalResult(
            tool_name=parsed.tool_name,
            records=parsed.records,
            structured=parsed.structured,
            provenance=provenance,
            provider_tool_name=parsed.provider_tool_name,
        )

    async def _retrieve_once(
        self,
        *,
        httpx: Any,
        client_session: Any,
        streamable_http_client: Any,
        headers: dict[str, str],
        query: str,
    ) -> Any:
        async with httpx.AsyncClient(headers=headers, timeout=self._timeout_seconds) as http_client:
            async with streamable_http_client(
                self._endpoint_url,
                http_client=http_client,
            ) as streams:
                read_stream, write_stream, _ = streams
                async with client_session(read_stream, write_stream) as session:
                    await session.initialize()
                    available = await session.list_tools()
                    available_tools = getattr(available, "tools", None)
                    if not isinstance(available_tools, (list, tuple)):
                        raise McpMalformedResponseError(
                            "CockroachDB Managed MCP tool list was malformed"
                        )
                    tool_names = {str(tool.name) for tool in available_tools}
                    if COCKROACH_READ_ONLY_TOOL not in tool_names:
                        raise InfrastructureUnavailableError(
                            "CockroachDB Managed MCP does not expose select_query"
                        )
                    arguments = self._select_query_arguments(query)
                    return await session.call_tool(COCKROACH_READ_ONLY_TOOL, arguments)

    @staticmethod
    def _parse_result(tool_name: str, result: Any) -> McpRetrievalResult:
        structured = getattr(result, "structured_content", None)
        payload: Mapping[str, Any] | None = structured if isinstance(structured, Mapping) else None
        if payload is None:
            for content in getattr(result, "content", ()):
                text = getattr(content, "text", None)
                if not text:
                    continue
                try:
                    decoded = json.loads(text)
                except (TypeError, ValueError):
                    continue
                if isinstance(decoded, Mapping):
                    payload = decoded
                    break
        if payload is None:
            raise McpMalformedResponseError(
                "MCP response did not contain structured retrieval data"
            )
        nested = payload.get("result")
        if isinstance(nested, Mapping):
            payload = nested
        if "records" in payload:
            records_raw = payload.get("records")
        elif "rows" in payload:
            records_raw = payload.get("rows")
        else:
            raise McpMalformedResponseError("MCP response did not contain records or rows")
        if not isinstance(records_raw, (list, tuple)):
            raise McpMalformedResponseError("MCP records must be a list")
        columns_raw = payload.get("columns", ())
        columns = tuple(str(column) for column in columns_raw) if isinstance(columns_raw, (list, tuple)) else ()
        normalized: list[dict[str, object]] = []
        for item in records_raw:
            if isinstance(item, Mapping):
                normalized.append({str(key): value for key, value in item.items()})
            elif isinstance(item, (list, tuple)) and columns:
                normalized.append(dict(zip(columns, item, strict=False)))
            else:
                raise McpMalformedResponseError(
                    "MCP rows must be objects or arrays with column names"
                )
        records = tuple(normalized)
        provenance_raw = payload.get("provenance", {})
        provenance = (
            {str(key): str(value) for key, value in provenance_raw.items()}
            if isinstance(provenance_raw, Mapping)
            else {}
        )
        return McpRetrievalResult(
            tool_name=tool_name,
            records=records,
            structured=True,
            provenance=provenance,
            provider_tool_name=COCKROACH_READ_ONLY_TOOL,
        )


def _status_code(error: BaseException) -> int | None:
    status = getattr(error, "status_code", None)
    if isinstance(status, int):
        return status
    response = getattr(error, "response", None)
    status = getattr(response, "status_code", None)
    return status if isinstance(status, int) else None


def _classify_mcp_error(error: BaseException) -> ManagedMcpUnavailableError:
    status = _status_code(error)
    detail = str(error).lower()
    if isinstance(error, TimeoutError) or "timeout" in detail:
        return McpTimeoutError("CockroachDB Managed MCP request timed out")
    if status in {401, 403} or any(
        token in detail for token in ("unauthorized", "forbidden", "access denied", "accessdenied")
    ):
        return McpAccessDeniedError("CockroachDB Managed MCP denied the configured credential")
    if status == 429 or any(token in detail for token in ("throttl", "rate limit", "quota")):
        return McpThrottledError("CockroachDB Managed MCP throttled the retrieval request")
    if "json" in detail or "structured" in detail or "malformed" in detail:
        return McpMalformedResponseError("CockroachDB Managed MCP returned a malformed response")
    return ManagedMcpUnavailableError("CockroachDB Managed MCP request failed")
