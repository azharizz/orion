from __future__ import annotations

import io
import json
from typing import Any

import pytest

from orion_backend.infrastructure.bedrock import (
    BedrockAccessDeniedError,
    BedrockMalformedOutputError,
    BedrockMantleGateway,
    BedrockRuntimeGateway,
    BedrockThrottledError,
    BedrockTimeoutError,
    BedrockUnsupportedModelError,
    EmbeddingDimensionMismatchError,
    mantle_openai_base_url,
)


class FakeResponses:
    def __init__(self, output: Any = '{"ok": true}', error: BaseException | None = None) -> None:
        self.output = output
        self.error = error
        self.calls: list[dict[str, Any]] = []

    def create(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        return {"output_text": self.output} if isinstance(self.output, str) else self.output


class FakeModelClient:
    def __init__(self, output: Any = '{"ok": true}', error: BaseException | None = None) -> None:
        self.responses = FakeResponses(output, error)


class FakeRuntimeClient:
    def __init__(self, output: Any = '{"ok": true}', error: BaseException | None = None) -> None:
        self.output = output
        self.error = error
        self.calls: list[dict[str, Any]] = []

    def converse(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        return {
            "output": {
                "message": {
                    "role": "assistant",
                    "content": [{"text": self.output}],
                }
            },
            "ResponseMetadata": {"RequestId": "req-nova-123"},
        }


class FakeEmbeddingClient:
    def __init__(self, values: Any, error: BaseException | None = None) -> None:
        self.values = values
        self.error = error
        self.calls: list[dict[str, Any]] = []

    def invoke_model(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        return {
            "body": io.BytesIO(json.dumps({"embedding": self.values}).encode("utf-8")),
        }


class ProviderError(RuntimeError):
    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code


def gateway(
    *,
    output: Any = '{"ok": true}',
    embedding: Any = (0.1, 0.2, 0.3),
    model_error: BaseException | None = None,
    embedding_error: BaseException | None = None,
) -> tuple[BedrockMantleGateway, FakeModelClient, FakeEmbeddingClient]:
    model_client = FakeModelClient(output, model_error)
    embedding_client = FakeEmbeddingClient(embedding, embedding_error)
    adapter = BedrockMantleGateway(
        region="us-east-1",
        client=model_client,
        embedding_client=embedding_client,
        embedding_dimensions=3,
    )
    return adapter, model_client, embedding_client


def test_luna_uses_the_explicit_mantle_openai_endpoint_and_responses_contract() -> None:
    adapter, model_client, _ = gateway()

    assert mantle_openai_base_url("us-east-1") == (
        "https://bedrock-mantle.us-east-1.api.aws/openai/v1"
    )
    assert adapter.mantle_base_url.endswith("/openai/v1")
    assert adapter.model_id == "openai.gpt-5.6-luna"
    assert adapter.chat_json(system="system", user="user") == {"ok": True}

    call = model_client.responses.calls[0]
    assert call["model"] == "openai.gpt-5.6-luna"
    assert call["instructions"] == "system"
    assert call["store"] is False
    assert call["input"][0]["content"][0] == {"type": "input_text", "text": "user"}


def test_nova_runtime_uses_boto3_converse_and_exposes_provider_trace() -> None:
    runtime_client = FakeRuntimeClient()
    embedding_client = FakeEmbeddingClient((0.1, 0.2, 0.3))
    adapter = BedrockRuntimeGateway(
        region="us-east-1",
        client=runtime_client,
        embedding_client=embedding_client,
        embedding_dimensions=3,
    )

    assert adapter.chat_json(system="system", user="user") == {"ok": True}
    call = runtime_client.calls[0]
    assert call["modelId"] == "amazon.nova-micro-v1:0"
    assert call["system"] == [{"text": "system"}]
    assert call["messages"] == [{"role": "user", "content": [{"text": "user"}]}]
    assert call["inferenceConfig"] == {"temperature": 0}
    assert adapter.last_trace is not None
    assert adapter.last_trace.model_dump(by_alias=True) == {
        "provider": "bedrock-runtime",
        "modelId": "amazon.nova-micro-v1:0",
        "region": "us-east-1",
        "requestId": "req-nova-123",
        "latencyMs": adapter.last_trace.latency_ms,
    }


def test_nova_runtime_does_not_fallback_when_converse_is_denied() -> None:
    runtime_client = FakeRuntimeClient(error=ProviderError(403, "AccessDeniedException"))
    adapter = BedrockRuntimeGateway(
        region="us-east-1",
        client=runtime_client,
        embedding_client=FakeEmbeddingClient((0.1, 0.2, 0.3)),
        embedding_dimensions=3,
    )

    with pytest.raises(BedrockAccessDeniedError, match="Nova Micro"):
        adapter.chat_json(system="system", user="user")
    assert adapter.last_trace is None


def test_successful_luna_response_exposes_only_safe_provider_trace_metadata() -> None:
    adapter, model_client, _ = gateway(
        output={
            "output_text": '{"ok": true}',
            "id": "resp-orion-123",
            "_request_id": "req-orion-456",
            "usage": {"input_tokens": 999, "output_tokens": 999},
            "prompt": "must not be retained",
        }
    )

    assert adapter.chat_json(system="secret system", user="secret user") == {"ok": True}

    trace = adapter.last_trace
    assert trace is not None
    assert trace.provider == "bedrock"
    assert trace.model_id == "openai.gpt-5.6-luna"
    assert trace.region == "us-east-1"
    assert trace.request_id == "req-orion-456"
    assert trace.latency_ms >= 0
    serialized = trace.model_dump(by_alias=True)
    assert set(serialized) == {"provider", "modelId", "region", "requestId", "latencyMs"}
    assert "secret system" not in str(serialized)
    assert "secret user" not in str(serialized)
    assert "usage" not in str(serialized)
    assert model_client.responses.calls[0]["instructions"] == "secret system"


def test_titan_embedding_request_is_explicit_and_dimension_checked() -> None:
    adapter, _, embedding_client = gateway(embedding=(0.1, 0.2, 0.3))

    assert adapter.embed("memory text") == (0.1, 0.2, 0.3)
    call = embedding_client.calls[0]
    assert call["modelId"] == "amazon.titan-embed-text-v2:0"
    assert json.loads(call["body"]) == {
        "inputText": "memory text",
        "dimensions": 3,
        "normalize": True,
    }


def test_titan_dimension_mismatch_is_explicit() -> None:
    adapter, _, _ = gateway(embedding=(0.1, 0.2))

    with pytest.raises(EmbeddingDimensionMismatchError, match="returned 2 dimensions; expected 3"):
        adapter.embed("memory text")


def test_malformed_luna_output_is_explicit() -> None:
    adapter, _, _ = gateway(output="not JSON")

    with pytest.raises(BedrockMalformedOutputError, match="invalid JSON"):
        adapter.chat_json(system="system", user="user")


@pytest.mark.parametrize(
    ("status", "message", "error_type"),
    [
        (403, "AccessDeniedException", BedrockAccessDeniedError),
        (404, "invalid model identifier", BedrockUnsupportedModelError),
        (429, "ThrottlingException", BedrockThrottledError),
        (408, "request timeout", BedrockTimeoutError),
    ],
)
def test_bedrock_provider_failures_are_typed(
    status: int, message: str, error_type: type[Exception]
) -> None:
    adapter, _, _ = gateway(model_error=ProviderError(status, message))

    with pytest.raises(error_type):
        adapter.chat_json(system="system", user="user")


def test_access_denied_clears_previous_trace_and_never_claims_success() -> None:
    adapter, model_client, _ = gateway()
    assert adapter.chat_json(system="system", user="user") == {"ok": True}
    assert adapter.last_trace is not None

    model_client.responses.error = ProviderError(401, "access_denied")
    with pytest.raises(BedrockAccessDeniedError):
        adapter.chat_json(system="system", user="user")
    assert adapter.last_trace is None


def test_empty_embedding_input_is_rejected_before_provider_call() -> None:
    adapter, _, embedding_client = gateway()

    with pytest.raises(ValueError, match="non-empty text"):
        adapter.embed(" ")
    assert embedding_client.calls == []
