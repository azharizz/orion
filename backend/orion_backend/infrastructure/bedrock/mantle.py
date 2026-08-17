"""Amazon Bedrock Mantle Responses and Titan embedding adapters.

Luna is intentionally isolated from the legacy ``bedrock-runtime`` Converse
surface. Its Bedrock model card exposes the OpenAI-compatible Mantle path at
``/openai/v1``; a classic ``get-foundation-model`` or Converse probe cannot
prove Luna availability and must never be used as an implicit fallback.

The OpenAI SDK's ``BedrockOpenAI`` client signs Mantle requests with the
server-side AWS credential chain (including ``AWS_PROFILE``) and keeps
credentials out of the browser. Titan Text Embeddings V2 is a separate native
``bedrock-runtime.invoke_model`` call because embeddings are not a Mantle
Responses operation.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Mapping
from time import monotonic
from typing import Any

from ...contracts.models import AgentProviderTrace
from ...errors import AdapterValidationError, InfrastructureUnavailableError

DEFAULT_BEDROCK_REGION = "us-east-1"
DEFAULT_MODEL_ID = "openai.gpt-5.6-luna"
DEFAULT_RUNTIME_MODEL_ID = "amazon.nova-micro-v1:0"
DEFAULT_EMBEDDING_MODEL_ID = "amazon.titan-embed-text-v2:0"
DEFAULT_EMBEDDING_DIMENSIONS = 1024

_REGION_RE = re.compile(r"^[a-z]{2}(?:-gov)?-[a-z]+-\d+$")


class BedrockUnavailableError(InfrastructureUnavailableError):
    """Base class for explicit Bedrock capability failures."""


class BedrockAccessDeniedError(BedrockUnavailableError):
    """AWS credentials or Bedrock model access were rejected."""


class BedrockUnsupportedModelError(BedrockUnavailableError):
    """The requested model or endpoint is unsupported in the configured region."""


class BedrockThrottledError(BedrockUnavailableError):
    """Bedrock rejected the request because a service quota was exceeded."""


class BedrockTimeoutError(BedrockUnavailableError):
    """The Bedrock request exceeded the adapter timeout."""


class BedrockMalformedOutputError(BedrockUnavailableError):
    """Bedrock returned a response that cannot satisfy the typed boundary."""


class EmbeddingDimensionMismatchError(BedrockUnavailableError):
    """Titan returned a vector with a dimension different from the schema."""


def mantle_openai_base_url(region: str = DEFAULT_BEDROCK_REGION) -> str:
    """Return Luna's exact OpenAI-compatible Mantle base URL."""

    _validate_region(region)
    return f"https://bedrock-mantle.{region}.api.aws/openai/v1"


class BedrockMantleGateway:
    """Typed gateway for Luna Responses and Titan V2 embeddings.

    ``client`` and ``embedding_client`` are injectable for deterministic unit
    tests. In production they are constructed lazily from ``openai[bedrock]``
    and boto3, using the AWS credential chain. No mock or OpenAI-compatible
    provider is selected by this class when Bedrock is unavailable.
    """

    def __init__(
        self,
        *,
        region: str = DEFAULT_BEDROCK_REGION,
        model_id: str = DEFAULT_MODEL_ID,
        embedding_model_id: str = DEFAULT_EMBEDDING_MODEL_ID,
        embedding_dimensions: int = DEFAULT_EMBEDDING_DIMENSIONS,
        timeout_seconds: float = 45.0,
        aws_profile: str | None = None,
        client: Any | None = None,
        embedding_client: Any | None = None,
        embedding_client_factory: Callable[..., Any] | None = None,
    ) -> None:
        _validate_region(region)
        if not model_id or not model_id.strip():
            raise AdapterValidationError("Bedrock model ID must be non-empty")
        if not embedding_model_id or not embedding_model_id.strip():
            raise AdapterValidationError("Bedrock embedding model ID must be non-empty")
        if embedding_dimensions <= 0:
            raise AdapterValidationError("embedding dimensions must be positive")
        if timeout_seconds <= 0:
            raise AdapterValidationError("Bedrock timeout must be positive")
        if aws_profile is not None and not aws_profile.strip():
            raise AdapterValidationError("AWS profile must be non-empty when provided")

        self.region = region
        self.model_id = model_id.strip()
        self.embedding_model_id = embedding_model_id.strip()
        self.embedding_dimensions = embedding_dimensions
        self.timeout_seconds = timeout_seconds
        self.aws_profile = aws_profile.strip() if aws_profile else None
        self.mantle_base_url = mantle_openai_base_url(region)
        self._last_trace: AgentProviderTrace | None = None
        self._client = client or self._build_openai_client()
        self._embedding_client = embedding_client or self._build_embedding_client(embedding_client_factory)

    @property
    def last_trace(self) -> AgentProviderTrace | None:
        """Return safe metadata for the most recent successful JSON response.

        Only provider provenance is retained. Prompts, response content,
        headers, credentials, and token counts are never retained here.
        """

        return self._last_trace

    def chat_json(self, *, system: str, user: str) -> Any:
        """Run one non-streaming Luna response and parse JSON text.

        The workflow owns schema validation and permits exactly one repair
        request. This method only requests untrusted text and never approves
        learner memory or performs a write.
        """

        self._last_trace = None
        started_at = monotonic()
        try:
            response = self._client.responses.create(
                model=self.model_id,
                instructions=system,
                input=[
                    {
                        "role": "user",
                        "content": [{"type": "input_text", "text": user}],
                    }
                ],
                store=False,
            )
        except Exception as error:
            raise _classify_openai_error(error) from error

        response_received_at = monotonic()
        content = _response_text(response)
        if content is None:
            raise BedrockMalformedOutputError(
                "Bedrock Mantle Luna response did not contain output text"
            )
        parsed = _parse_json_content(content)
        self._last_trace = AgentProviderTrace(
            provider="bedrock",
            model_id=self.model_id,
            region=self.region,
            request_id=_response_identifier(response, "request_id"),
            latency_ms=max(0, int((response_received_at - started_at) * 1000)),
        )
        return parsed

    def embed(self, text: str) -> tuple[float, ...]:
        """Create a 1024-dimensional Titan Text Embeddings V2 vector."""

        if not isinstance(text, str) or not text.strip():
            raise AdapterValidationError("embedding input must be non-empty text")
        payload = {
            "inputText": text,
            "dimensions": self.embedding_dimensions,
            "normalize": True,
        }
        try:
            response = self._embedding_client.invoke_model(
                modelId=self.embedding_model_id,
                body=json.dumps(payload),
                contentType="application/json",
                accept="application/json",
            )
        except Exception as error:
            raise _classify_boto_error(error) from error

        raw_body = response.get("body") if isinstance(response, Mapping) else None
        decoded = _read_json_body(raw_body)
        values = decoded.get("embedding") if isinstance(decoded, Mapping) else None
        if not isinstance(values, list):
            raise BedrockMalformedOutputError(
                "Titan embedding response did not contain an embedding array"
            )
        try:
            vector = tuple(float(value) for value in values)
        except (TypeError, ValueError) as error:
            raise BedrockMalformedOutputError(
                "Titan embedding response contained a non-numeric vector"
            ) from error
        if len(vector) != self.embedding_dimensions:
            raise EmbeddingDimensionMismatchError(
                f"Titan embedding returned {len(vector)} dimensions; "
                f"expected {self.embedding_dimensions}"
            )
        return vector

    def _build_openai_client(self) -> Any:
        try:
            from openai import BedrockOpenAI
        except ImportError as error:  # pragma: no cover - exercised in packaging environments
            raise BedrockUnavailableError(
                "openai[bedrock] is required for Bedrock Mantle Luna inference"
            ) from error

        try:
            return BedrockOpenAI(
                aws_region=self.region,
                aws_profile=self.aws_profile,
                base_url=self.mantle_base_url,
                timeout=self.timeout_seconds,
                max_retries=0,
            )
        except Exception as error:
            raise BedrockUnavailableError(
                "Bedrock Mantle provider could not be initialized from AWS credentials"
            ) from error

    def _build_embedding_client(self, factory: Callable[..., Any] | None) -> Any:
        if factory is not None:
            try:
                return factory(
                    region_name=self.region,
                    profile_name=self.aws_profile,
                    timeout_seconds=self.timeout_seconds,
                )
            except Exception as error:
                raise BedrockUnavailableError(
                    "Bedrock runtime embedding client could not be initialized"
                ) from error
        try:
            import boto3
            from botocore.config import Config
        except ImportError as error:  # pragma: no cover - exercised in packaging environments
            raise BedrockUnavailableError(
                "boto3 is required for Titan Text Embeddings V2"
            ) from error
        try:
            session = boto3.Session(
                region_name=self.region,
                profile_name=self.aws_profile,
            )
            return session.client(
                "bedrock-runtime",
                region_name=self.region,
                config=Config(
                    connect_timeout=self.timeout_seconds,
                    read_timeout=self.timeout_seconds,
                    retries={"mode": "standard", "max_attempts": 1},
                ),
            )
        except Exception as error:
            raise BedrockUnavailableError(
                "Bedrock runtime embedding client could not be initialized from AWS credentials"
            ) from error


class BedrockRuntimeGateway:
    """Explicit Amazon Nova Micro gateway using Bedrock Runtime Converse.

    This provider is intentionally separate from :class:`BedrockMantleGateway`.
    Selecting ``INFERENCE_PROVIDER=bedrock-runtime`` opts into Nova Micro via
    boto3's ``bedrock-runtime.converse`` API; it never changes the Mantle Luna
    model or silently falls back to mock/OpenAI-compatible inference.
    """

    def __init__(
        self,
        *,
        region: str = DEFAULT_BEDROCK_REGION,
        model_id: str = DEFAULT_RUNTIME_MODEL_ID,
        embedding_model_id: str = DEFAULT_EMBEDDING_MODEL_ID,
        embedding_dimensions: int = DEFAULT_EMBEDDING_DIMENSIONS,
        timeout_seconds: float = 45.0,
        aws_profile: str | None = None,
        client: Any | None = None,
        embedding_client: Any | None = None,
        embedding_client_factory: Callable[..., Any] | None = None,
    ) -> None:
        _validate_region(region)
        if not model_id or not model_id.strip():
            raise AdapterValidationError("Bedrock Runtime model ID must be non-empty")
        if not embedding_model_id or not embedding_model_id.strip():
            raise AdapterValidationError("Bedrock embedding model ID must be non-empty")
        if embedding_dimensions <= 0:
            raise AdapterValidationError("embedding dimensions must be positive")
        if timeout_seconds <= 0:
            raise AdapterValidationError("Bedrock timeout must be positive")
        if aws_profile is not None and not aws_profile.strip():
            raise AdapterValidationError("AWS profile must be non-empty when provided")

        self.provider = "bedrock-runtime"
        self.region = region
        self.model_id = model_id.strip()
        self.embedding_model_id = embedding_model_id.strip()
        self.embedding_dimensions = embedding_dimensions
        self.timeout_seconds = timeout_seconds
        self.aws_profile = aws_profile.strip() if aws_profile else None
        self._last_trace: AgentProviderTrace | None = None
        self._client = client or self._build_runtime_client()
        self._embedding_client = embedding_client or self._build_embedding_client(embedding_client_factory)

    @property
    def last_trace(self) -> AgentProviderTrace | None:
        return self._last_trace

    def chat_json(self, *, system: str, user: str) -> Any:
        """Run one non-streaming Nova Micro Converse request and parse JSON."""

        self._last_trace = None
        started_at = monotonic()
        try:
            response = self._client.converse(
                modelId=self.model_id,
                system=[{"text": system}],
                messages=[{"role": "user", "content": [{"text": user}]}],
                inferenceConfig={"temperature": 0},
            )
        except Exception as error:
            raise _classify_runtime_error(error) from error

        content = _converse_response_text(response)
        if content is None:
            raise BedrockMalformedOutputError(
                "Bedrock Runtime Nova Micro response did not contain output text"
            )
        parsed = _parse_json_content(content)
        response_received_at = monotonic()
        self._last_trace = AgentProviderTrace(
            provider="bedrock-runtime",
            model_id=self.model_id,
            region=self.region,
            request_id=_runtime_request_id(response),
            latency_ms=max(0, int((response_received_at - started_at) * 1000)),
        )
        return parsed

    def embed(self, text: str) -> tuple[float, ...]:
        """Use the same explicit Titan V2 embedding contract as the Mantle path."""

        if not isinstance(text, str) or not text.strip():
            raise AdapterValidationError("embedding input must be non-empty text")
        payload = {
            "inputText": text,
            "dimensions": self.embedding_dimensions,
            "normalize": True,
        }
        try:
            response = self._embedding_client.invoke_model(
                modelId=self.embedding_model_id,
                body=json.dumps(payload),
                contentType="application/json",
                accept="application/json",
            )
        except Exception as error:
            raise _classify_boto_error(error) from error

        decoded = _read_json_body(response.get("body") if isinstance(response, Mapping) else None)
        values = decoded.get("embedding")
        if not isinstance(values, list):
            raise BedrockMalformedOutputError(
                "Titan embedding response did not contain an embedding array"
            )
        try:
            vector = tuple(float(value) for value in values)
        except (TypeError, ValueError) as error:
            raise BedrockMalformedOutputError(
                "Titan embedding response contained a non-numeric vector"
            ) from error
        if len(vector) != self.embedding_dimensions:
            raise EmbeddingDimensionMismatchError(
                f"Titan embedding returned {len(vector)} dimensions; "
                f"expected {self.embedding_dimensions}"
            )
        return vector

    def _build_runtime_client(self) -> Any:
        try:
            import boto3
            from botocore.config import Config
        except ImportError as error:  # pragma: no cover - optional live dependency
            raise BedrockUnavailableError(
                "boto3 is required for Bedrock Runtime Nova Micro inference"
            ) from error
        try:
            session = boto3.Session(region_name=self.region, profile_name=self.aws_profile)
            return session.client(
                "bedrock-runtime",
                region_name=self.region,
                config=Config(
                    connect_timeout=self.timeout_seconds,
                    read_timeout=self.timeout_seconds,
                    retries={"mode": "standard", "max_attempts": 1},
                ),
            )
        except Exception as error:
            raise BedrockUnavailableError(
                "Bedrock Runtime client could not be initialized from AWS credentials"
            ) from error

    def _build_embedding_client(self, factory: Callable[..., Any] | None) -> Any:
        if factory is not None:
            try:
                return factory(
                    region_name=self.region,
                    profile_name=self.aws_profile,
                    timeout_seconds=self.timeout_seconds,
                )
            except Exception as error:
                raise BedrockUnavailableError(
                    "Bedrock runtime embedding client could not be initialized"
                ) from error
        return self._build_runtime_client()


def _validate_region(region: str) -> None:
    if not isinstance(region, str) or _REGION_RE.fullmatch(region.strip()) is None:
        raise AdapterValidationError("Bedrock region must be a valid AWS region")


def _converse_response_text(response: Any) -> str | None:
    if not isinstance(response, Mapping):
        return None
    output = response.get("output")
    if not isinstance(output, Mapping):
        return None
    message = output.get("message")
    if not isinstance(message, Mapping):
        return None
    content = message.get("content")
    if not isinstance(content, (list, tuple)):
        return None
    chunks = [item.get("text") for item in content if isinstance(item, Mapping) and isinstance(item.get("text"), str)]
    return "".join(chunks).strip() or None


def _runtime_request_id(response: Any) -> str | None:
    if not isinstance(response, Mapping):
        return None
    metadata = response.get("ResponseMetadata")
    if not isinstance(metadata, Mapping):
        return None
    value = metadata.get("RequestId")
    return value.strip() if isinstance(value, str) and value.strip() else None


def _response_identifier(response: Any, name: str) -> str | None:
    """Read only provider IDs; never copy arbitrary response fields."""

    if isinstance(response, Mapping):
        value = response.get(name) or response.get(f"_{name}")
    else:
        value = getattr(response, f"_{name}", None) or getattr(response, name, None)
    if isinstance(value, str) and value.strip():
        return value.strip()
    return None


def _response_text(response: Any) -> str | None:
    direct = getattr(response, "output_text", None)
    if isinstance(direct, str) and direct.strip():
        return direct
    if isinstance(response, Mapping):
        direct = response.get("output_text")
        if isinstance(direct, str) and direct.strip():
            return direct
        output = response.get("output")
    else:
        output = getattr(response, "output", None)
    if not isinstance(output, (list, tuple)):
        return None
    chunks: list[str] = []
    for item in output:
        item_mapping = item if isinstance(item, Mapping) else _object_mapping(item)
        if not item_mapping:
            continue
        content = item_mapping.get("content")
        if not isinstance(content, (list, tuple)):
            continue
        for part in content:
            part_mapping = part if isinstance(part, Mapping) else _object_mapping(part)
            if not part_mapping:
                continue
            text = part_mapping.get("text")
            if isinstance(text, str):
                chunks.append(text)
    return "".join(chunks).strip() or None


def _object_mapping(value: Any) -> dict[str, Any]:
    if value is None:
        return {}
    model_dump = getattr(value, "model_dump", None)
    if callable(model_dump):
        dumped = model_dump()
        return dumped if isinstance(dumped, dict) else {}
    return {
        key: getattr(value, key)
        for key in ("type", "content", "text", "output")
        if hasattr(value, key)
    }


def _parse_json_content(content: str) -> Any:
    value = content.strip()
    value = re.sub(r"^```(?:json)?\s*|\s*```$", "", value, flags=re.IGNORECASE)
    try:
        return json.loads(value)
    except json.JSONDecodeError as error:
        raise BedrockMalformedOutputError("Bedrock Mantle Luna returned invalid JSON") from error


def _read_json_body(body: Any) -> Mapping[str, Any]:
    if body is None:
        raise BedrockMalformedOutputError("Titan embedding response body was empty")
    try:
        raw = body.read() if hasattr(body, "read") else body
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8")
        decoded = json.loads(raw) if isinstance(raw, str) else raw
    except (AttributeError, UnicodeDecodeError, TypeError, ValueError) as error:
        raise BedrockMalformedOutputError("Titan embedding response was not valid JSON") from error
    if not isinstance(decoded, Mapping):
        raise BedrockMalformedOutputError("Titan embedding response was not a JSON object")
    return decoded


def _status_code(error: BaseException) -> int | None:
    status = getattr(error, "status_code", None)
    if isinstance(status, int):
        return status
    response = getattr(error, "response", None)
    status = getattr(response, "status_code", None)
    return status if isinstance(status, int) else None


def _error_text(error: BaseException) -> str:
    parts = [str(error)]
    for attribute in ("body", "code", "error", "response"):
        value = getattr(error, attribute, None)
        if value is not None:
            parts.append(str(value))
    return " ".join(parts).lower()


def _classify_openai_error(error: BaseException) -> BedrockUnavailableError:
    name = type(error).__name__.lower()
    status = _status_code(error)
    detail = _error_text(error)
    if "timeout" in name or "timeout" in detail or status in {408, 504}:
        return BedrockTimeoutError("Bedrock Mantle Luna request timed out")
    if status in {401, 403} or any(token in detail for token in ("unauthorized", "forbidden", "access denied")):
        return BedrockAccessDeniedError("Bedrock Mantle denied Luna access")
    if status == 429 or any(token in detail for token in ("rate limit", "throttl", "quota exceeded")):
        return BedrockThrottledError("Bedrock Mantle throttled the Luna request")
    if status in {400, 404} and any(
        token in detail
        for token in ("invalid model", "model not found", "unsupported model", "not available", "region")
    ):
        return BedrockUnsupportedModelError(
            "Bedrock Mantle Luna is unavailable for the configured region or model ID"
        )
    if "connection" in name or "connect" in detail or "network" in detail:
        return BedrockUnavailableError("Bedrock Mantle Luna endpoint could not be reached")
    return BedrockUnavailableError("Bedrock Mantle Luna request failed")


def _classify_boto_error(error: BaseException) -> BedrockUnavailableError:
    name = type(error).__name__.lower()
    status = _status_code(error)
    detail = _error_text(error)
    if "timeout" in name or "timeout" in detail:
        return BedrockTimeoutError("Bedrock Titan embedding request timed out")
    if status in {401, 403} or any(token in detail for token in ("accessdenied", "access denied", "unauthorized", "forbidden")):
        return BedrockAccessDeniedError("Bedrock denied Titan embedding access")
    if status == 429 or any(token in detail for token in ("throttl", "rate exceeded", "quota")):
        return BedrockThrottledError("Bedrock throttled the Titan embedding request")
    if status in {400, 404} and any(
        token in detail for token in ("model", "region", "validation", "not found")
    ):
        return BedrockUnsupportedModelError(
            "Titan Text Embeddings V2 is unavailable for the configured region or model ID"
        )
    if "endpoint" in name or "connection" in name or "connect" in detail:
        return BedrockUnavailableError("Bedrock Titan embedding endpoint could not be reached")
    return BedrockUnavailableError("Bedrock Titan embedding request failed")


def _classify_runtime_error(error: BaseException) -> BedrockUnavailableError:
    name = type(error).__name__.lower()
    status = _status_code(error)
    detail = _error_text(error)
    if "timeout" in name or "timeout" in detail:
        return BedrockTimeoutError("Bedrock Runtime Nova Micro request timed out")
    if status in {401, 403} or any(token in detail for token in ("accessdenied", "access denied", "unauthorized", "forbidden")):
        return BedrockAccessDeniedError("Bedrock denied Nova Micro access")
    if status == 429 or any(token in detail for token in ("throttl", "rate exceeded", "quota")):
        return BedrockThrottledError("Bedrock throttled the Nova Micro request")
    if status in {400, 404} and any(token in detail for token in ("model", "region", "validation", "not found")):
        return BedrockUnsupportedModelError(
            "Nova Micro is unavailable for the configured region or model ID"
        )
    if "endpoint" in name or "connection" in name or "connect" in detail:
        return BedrockUnavailableError("Bedrock Runtime Nova Micro endpoint could not be reached")
    return BedrockUnavailableError("Bedrock Runtime Nova Micro request failed")
