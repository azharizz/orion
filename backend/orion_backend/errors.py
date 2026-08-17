"""Typed errors shared by infrastructure adapters."""

from __future__ import annotations


class InfrastructureError(RuntimeError):
    """Base class for expected infrastructure failures."""


class ConfigurationError(InfrastructureError):
    """Raised when a provider is not configured safely."""


class InfrastructureUnavailableError(InfrastructureError):
    """Raised when an optional provider dependency or endpoint is unavailable."""


class ProviderError(InfrastructureUnavailableError):
    """Safe, typed failure returned by an external model or embedding provider.

    Error messages intentionally contain only stable classifications. Provider
    response bodies, prompts, credentials, and request payloads must never be
    copied into an exception that can reach an API response or a log sink.
    """

    def __init__(
        self,
        message: str,
        *,
        provider: str,
        status_code: int | None = None,
        request_id: str | None = None,
    ) -> None:
        super().__init__(message)
        self.provider = provider
        self.status_code = status_code
        self.request_id = request_id


class ProviderRequestError(ProviderError):
    """The provider rejected a request as invalid."""


class ProviderAuthenticationError(ProviderError):
    """The provider rejected the configured credentials or authorization."""


class ProviderBillingError(ProviderError):
    """The provider rejected a request because billing or credits are unavailable."""


class ProviderNotFoundError(ProviderError):
    """The provider could not find the requested model or endpoint."""


class ProviderRateLimitError(ProviderError):
    """The provider rate-limited or quota-limited the request."""


class ProviderServerError(ProviderError):
    """The provider returned a server-side failure."""


class ProviderUnavailableError(ProviderError):
    """The provider could not be reached or timed out before a response."""


class ProviderTimeoutError(ProviderUnavailableError):
    """The provider request exceeded the configured timeout."""


class ProviderMalformedResponseError(ProviderError):
    """The provider response could not satisfy the typed adapter boundary."""


class ProviderEmbeddingDimensionError(ProviderMalformedResponseError):
    """The provider returned a vector with the wrong number of dimensions."""


class AdapterValidationError(InfrastructureError, ValueError):
    """Raised when an adapter input violates a provider contract."""


class MigrationError(InfrastructureError):
    """Raised when an additive migration cannot be planned or applied."""
