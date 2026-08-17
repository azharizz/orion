from __future__ import annotations

from typing import Any

import httpx
import pytest

from orion_backend import main as main_module
from orion_backend.agent.live_agent import OpenAICompatibleGateway
from orion_backend.config import (
    DEFAULT_OPENROUTER_FALLBACK_MODEL,
    DEFAULT_OPENROUTER_MODEL,
    Settings,
)
from orion_backend.errors import (
    AdapterValidationError,
    ProviderAuthenticationError,
    ProviderBillingError,
    ProviderEmbeddingDimensionError,
    ProviderMalformedResponseError,
    ProviderNotFoundError,
    ProviderRateLimitError,
    ProviderRequestError,
    ProviderServerError,
    ProviderTimeoutError,
)


class FakeResponse:
    def __init__(self, status_code: int, payload: Any, headers: dict[str, str] | None = None) -> None:
        self.status_code = status_code
        self._payload = payload
        self.headers = headers or {}

    def json(self) -> Any:
        if isinstance(self._payload, BaseException):
            raise self._payload
        return self._payload

    def iter_bytes(self):
        if isinstance(self._payload, BaseException):
            raise self._payload
        import json

        yield json.dumps(self._payload).encode()


class FakeStream:
    def __init__(self, response: FakeResponse) -> None:
        self.response = response

    def __enter__(self) -> FakeResponse:
        return self.response

    def __exit__(self, *_args: Any) -> None:
        return None


def stream_for(response: FakeResponse):
    return FakeStream(response)


def make_gateway(**overrides: Any) -> OpenAICompatibleGateway:
    values: dict[str, Any] = {
        "model_base_url": "https://openrouter.ai/api/v1",
        "model_api_key": "secret-key-must-not-escape",
        "model_name": DEFAULT_OPENROUTER_MODEL,
        "embedding_base_url": "https://openrouter.ai/api/v1",
        "embedding_api_key": None,
        "embedding_model": "openai/text-embedding-3-small",
        "embedding_dimensions": 3,
        "timeout_seconds": 1,
        "embedding_timeout_seconds": 1,
        "provider": "openrouter",
        "region": "global",
        "max_output_tokens": 17,
    }
    values.update(overrides)
    return OpenAICompatibleGateway(**values)


def test_settings_use_explicit_openrouter_defaults_and_safe_disclosure() -> None:
    settings = Settings(enable_mock_data=False, model_api_key="server-only-key")

    assert settings.inference_provider == "openrouter"
    assert settings.model_base_url == "https://openrouter.ai/api/v1"
    assert settings.model_name == DEFAULT_OPENROUTER_MODEL
    assert settings.model_fallback_name == DEFAULT_OPENROUTER_FALLBACK_MODEL
    assert settings.embedding_base_url == "https://openrouter.ai/api/v1"
    assert settings.embedding_model == "openai/text-embedding-3-small"
    assert settings.embedding_dimensions == 1024
    status = settings.runtime_status()
    assert status["inference_provider"] == "openrouter"
    assert status["model_id"] == DEFAULT_OPENROUTER_MODEL
    assert status["region"] == "global"
    assert "server-only-key" not in str(status)


def test_openrouter_payloads_trace_and_auth_header(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict[str, Any]] = []

    def stream(method: str, url: str, **kwargs: Any) -> FakeStream:
        assert method == "POST"
        calls.append({"url": url, **kwargs})
        if url.endswith("/chat/completions"):
            return stream_for(FakeResponse(
                200,
                {"choices": [{"message": {"content": '{"valid": true}'}}]},
                {"x-request-id": "req-chat"},
            ))
        return stream_for(FakeResponse(200, {"data": [{"embedding": [1, 0, 0]}]}, {"request-id": "req-embed"}))

    monkeypatch.setattr(httpx, "stream", stream)
    gateway = make_gateway()

    assert gateway.chat_json(system="return JSON", user="hello") == {"valid": True}
    chat_call = calls[0]
    assert chat_call["url"] == "https://openrouter.ai/api/v1/chat/completions"
    assert chat_call["headers"]["Authorization"] == "Bearer secret-key-must-not-escape"
    assert chat_call["json"]["model"] == DEFAULT_OPENROUTER_MODEL
    assert chat_call["json"]["max_tokens"] == 17
    assert chat_call["json"]["reasoning"] == {"effort": "none"}
    assert chat_call["json"]["response_format"] == {"type": "json_object"}
    assert gateway.last_trace is not None
    assert gateway.last_trace.provider == "openrouter"
    assert gateway.last_trace.region == "global"
    assert gateway.last_trace.request_id == "req-chat"

    assert gateway.embed("memory") == (1.0, 0.0, 0.0)
    embedding_call = calls[1]
    assert embedding_call["json"]["dimensions"] == 3
    assert gateway.last_trace is not None
    assert gateway.last_trace.model_id == "openai/text-embedding-3-small"
    assert gateway.last_trace.request_id == "req-embed"


def test_openrouter_keeps_typed_contract_in_json_mode(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict[str, Any]] = []

    def stream(method: str, url: str, **kwargs: Any) -> FakeStream:
        assert method == "POST"
        calls.append({"url": url, **kwargs})
        return stream_for(FakeResponse(200, {"choices": [{"message": {"content": '{"valid": true}'}}]}))

    monkeypatch.setattr(httpx, "stream", stream)
    gateway = make_gateway()

    assert gateway.chat_json(
        system="return JSON",
        user="hello",
        response_schema={"type": "object", "properties": {"valid": {"type": "boolean"}}},
    ) == {"valid": True}
    assert calls[0]["json"]["response_format"] == {"type": "json_object"}


def test_openrouter_uses_only_qwen_as_one_bounded_chat_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[dict[str, Any]] = []

    def stream(method: str, url: str, **kwargs: Any) -> FakeStream:
        calls.append({"url": url, **kwargs})
        if len(calls) == 1:
            return stream_for(FakeResponse(504, {"error": "upstream timeout"}))
        return stream_for(
            FakeResponse(
                200,
                {"choices": [{"message": {"content": '{"fallback": true}'}}]},
                {"x-request-id": "req-qwen"},
            )
        )

    monkeypatch.setattr(httpx, "stream", stream)
    gateway = make_gateway()

    assert gateway.chat_json(system="return JSON", user="hello") == {"fallback": True}
    assert [call["json"]["model"] for call in calls] == [
        DEFAULT_OPENROUTER_MODEL,
        DEFAULT_OPENROUTER_FALLBACK_MODEL,
    ]
    assert gateway.last_trace is not None
    assert gateway.last_trace.model_id == DEFAULT_OPENROUTER_FALLBACK_MODEL
    assert gateway.last_trace.request_id == "req-qwen"


@pytest.mark.parametrize("status", [401, 402, 404, 422])
def test_openrouter_does_not_fallback_configuration_failures(
    monkeypatch: pytest.MonkeyPatch,
    status: int,
) -> None:
    calls: list[dict[str, Any]] = []

    def stream(method: str, url: str, **kwargs: Any) -> FakeStream:
        calls.append({"url": url, **kwargs})
        return stream_for(FakeResponse(status, {"error": "provider failure"}))

    monkeypatch.setattr(httpx, "stream", stream)
    expected_errors = {
        401: ProviderAuthenticationError,
        402: ProviderBillingError,
        404: ProviderNotFoundError,
        422: ProviderRequestError,
    }
    with pytest.raises(expected_errors[status]) as raised:
        make_gateway().chat_json(system="system", user="prompt")
    assert getattr(raised.value, "status_code") == status
    assert len(calls) == 1


def test_openrouter_rejects_gemini_or_another_fallback_model() -> None:
    with pytest.raises(AdapterValidationError, match="deepseek"):
        make_gateway(model_name="google/gemini-2.5-flash-lite")
    with pytest.raises(AdapterValidationError, match="qwen"):
        make_gateway(model_fallback_name="google/gemini-2.5-flash-lite")


def test_openrouter_uses_body_generation_id_when_header_is_absent(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        httpx,
        "stream",
        lambda *_args, **_kwargs: stream_for(FakeResponse(
            200,
            {
                "id": "gen-body-id",
                "choices": [{"message": {"content": '{\"valid\": true}'}}],
            },
        )),
    )

    gateway = make_gateway()
    assert gateway.chat_json(system="return JSON", user="hello") == {"valid": True}
    assert gateway.last_trace is not None
    assert gateway.last_trace.request_id == "gen-body-id"


@pytest.mark.parametrize(
    ("status", "error_type"),
    [
        (401, ProviderAuthenticationError),
        (402, ProviderBillingError),
        (404, ProviderNotFoundError),
        (408, ProviderTimeoutError),
        (429, ProviderRateLimitError),
        (500, ProviderServerError),
    ],
)
def test_openrouter_http_failures_are_typed_and_redacted(
    monkeypatch: pytest.MonkeyPatch,
    status: int,
    error_type: type[Exception],
) -> None:
    monkeypatch.setattr(
        httpx,
        "stream",
        lambda *_args, **_kwargs: stream_for(FakeResponse(status, {"error": "secret prompt and key"})),
    )

    with pytest.raises(error_type) as raised:
        make_gateway().chat_json(system="system", user="prompt")

    assert "secret" not in str(raised.value)
    assert getattr(raised.value, "status_code") == status


def test_openrouter_timeout_and_malformed_payloads_are_typed(monkeypatch: pytest.MonkeyPatch) -> None:
    def timeout(*_args: Any, **_kwargs: Any) -> None:
        raise httpx.ReadTimeout("secret prompt")

    monkeypatch.setattr(httpx, "stream", timeout)
    with pytest.raises(ProviderTimeoutError):
        make_gateway().chat_json(system="system", user="prompt")

    monkeypatch.setattr(
        httpx,
        "stream",
        lambda *_args, **_kwargs: stream_for(FakeResponse(200, ValueError("secret response"))),
    )
    with pytest.raises(ProviderMalformedResponseError):
        make_gateway().chat_json(system="system", user="prompt")

    monkeypatch.setattr(
        httpx,
        "stream",
        lambda *_args, **_kwargs: stream_for(FakeResponse(200, {"data": [{"embedding": ["not-a-number"]}]})),
    )
    with pytest.raises(ProviderMalformedResponseError):
        make_gateway().embed("memory")


def test_openrouter_rejects_embedding_dimension_mismatch_and_large_input(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        httpx,
        "stream",
        lambda *_args, **_kwargs: stream_for(FakeResponse(200, {"data": [{"embedding": [1, 0]}]})),
    )
    with pytest.raises(ProviderEmbeddingDimensionError):
        make_gateway().embed("memory")

    gateway = make_gateway(max_input_chars=4)
    with pytest.raises(AdapterValidationError, match="character limit"):
        gateway.chat_json(system="okay", user="too long")


def test_service_selection_builds_openrouter_gateway(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, Any] = {}

    class Gateway:
        def __init__(self, **kwargs: Any) -> None:
            captured.update(kwargs)

    monkeypatch.setattr(main_module, "OpenAICompatibleGateway", Gateway)
    monkeypatch.setattr(main_module, "CockroachConnectionFactory", lambda *_args: object())
    monkeypatch.setattr(main_module, "CockroachSnapshotRepository", lambda *_args, **_kwargs: object())
    monkeypatch.setattr(main_module, "CockroachVectorMemoryStore", lambda *_args, **_kwargs: object())
    monkeypatch.setattr(main_module, "CockroachManagedMcpClient", lambda *_args, **_kwargs: object())
    monkeypatch.setattr(main_module, "_build_live_object_store", lambda _settings: object())

    settings = Settings(
        enable_mock_data=False,
        database_url="postgresql://db.invalid/orion",
        cockroach_mcp_url="https://mcp.invalid",
        cockroach_mcp_cluster_id="cluster",
        cockroach_mcp_token="mcp-token",
        session_signing_secret="session-secret",
        object_store_provider="s3",
        s3_bucket="orion-artifacts",
        model_api_key="openrouter-secret",
    )

    main_module._build_service(settings)

    assert captured["provider"] == "openrouter"
    assert captured["region"] == "global"
    assert captured["model_name"] == DEFAULT_OPENROUTER_MODEL
    assert captured["model_fallback_name"] == DEFAULT_OPENROUTER_FALLBACK_MODEL
    assert captured["embedding_model"] == "openai/text-embedding-3-small"
    assert captured["embedding_dimensions"] == 1024
