"""Explicit Amazon Bedrock Mantle and Titan adapter boundary."""

from .mantle import (
    DEFAULT_BEDROCK_REGION,
    DEFAULT_EMBEDDING_DIMENSIONS,
    DEFAULT_EMBEDDING_MODEL_ID,
    DEFAULT_MODEL_ID,
    DEFAULT_RUNTIME_MODEL_ID,
    BedrockAccessDeniedError,
    BedrockMalformedOutputError,
    BedrockMantleGateway,
    BedrockRuntimeGateway,
    BedrockThrottledError,
    BedrockTimeoutError,
    BedrockUnavailableError,
    BedrockUnsupportedModelError,
    EmbeddingDimensionMismatchError,
    mantle_openai_base_url,
)

__all__ = [
    "DEFAULT_BEDROCK_REGION",
    "DEFAULT_EMBEDDING_DIMENSIONS",
    "DEFAULT_EMBEDDING_MODEL_ID",
    "DEFAULT_MODEL_ID",
    "DEFAULT_RUNTIME_MODEL_ID",
    "BedrockAccessDeniedError",
    "BedrockMalformedOutputError",
    "BedrockMantleGateway",
    "BedrockRuntimeGateway",
    "BedrockThrottledError",
    "BedrockTimeoutError",
    "BedrockUnavailableError",
    "BedrockUnsupportedModelError",
    "EmbeddingDimensionMismatchError",
    "mantle_openai_base_url",
]
