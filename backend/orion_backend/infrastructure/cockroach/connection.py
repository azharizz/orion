"""Lazy psycopg connection factory with no credential-bearing logging."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from threading import Lock
from typing import Any

from ...errors import ConfigurationError, InfrastructureUnavailableError


class CockroachConnectionFactory:
    """Create short-lived psycopg connections from a server-only URL.

    The URL is intentionally not exposed in ``repr`` or error messages. The
    caller owns transaction boundaries and should use a separate least-
    privilege runtime identity from the migration identity.
    """

    def __init__(self, database_url: str | None, *, connect_timeout: float = 10.0) -> None:
        if not database_url:
            raise ConfigurationError("DATABASE_URL is required for CockroachDB access")
        if connect_timeout <= 0:
            raise ConfigurationError("connect_timeout must be positive")
        self._database_url = database_url
        self._connect_timeout = connect_timeout
        self._pool: Any | None = None
        self._pool_lock = Lock()

    def _psycopg(self) -> Any:
        try:
            import psycopg
        except ImportError as exc:  # pragma: no cover - exercised in dependency smoke tests
            raise InfrastructureUnavailableError(
                "psycopg is not installed; install the backend runtime dependencies"
            ) from exc
        return psycopg

    def _connection_pool(self) -> Any:
        if self._pool is not None:
            return self._pool
        try:
            from psycopg_pool import ConnectionPool
        except ImportError as exc:  # pragma: no cover - exercised in packaging smoke tests
            raise InfrastructureUnavailableError(
                "psycopg-pool is not installed for CockroachDB access"
            ) from exc
        with self._pool_lock:
            if self._pool is None:
                self._pool = ConnectionPool(
                    conninfo=self._database_url,
                    kwargs={
                        "connect_timeout": self._connect_timeout,
                        "application_name": "orion-backend",
                    },
                    min_size=0,
                    max_size=2,
                    open=True,
                )
        return self._pool

    @contextmanager
    def connection(self) -> Iterator[Any]:
        self._psycopg()
        pool = self._connection_pool()
        try:
            connection = pool.getconn(timeout=self._connect_timeout)
        except Exception as exc:
            # Do not expose the provider message: it can contain the connection
            # string or TLS details. The exception class and SQLSTATE are safe
            # enough to distinguish DNS/TLS/authentication failures in a probe.
            error_type = type(exc).__name__
            sqlstate = getattr(exc, "sqlstate", None)
            suffix = f", sqlstate={sqlstate}" if isinstance(sqlstate, str) and sqlstate else ""
            raw_error = str(exc).lower()
            if any(token in raw_error for token in ("ssl", "tls", "certificate")):
                category = "tls"
            elif any(token in raw_error for token in ("resolve", "name or service", "nodename")):
                category = "dns"
            elif any(token in raw_error for token in ("timeout", "timed out")):
                category = "timeout"
            elif any(token in raw_error for token in ("password", "authentication", "auth")):
                category = "authentication"
            elif any(token in raw_error for token in ("connection", "network", "socket")):
                category = "network"
            else:
                category = "provider"
            raise InfrastructureUnavailableError(
                f"CockroachDB connection failed ({error_type}, category={category}{suffix})"
            ) from exc
        try:
            # Do not wrap exceptions raised by application code inside the
            # transaction. Snapshot conflicts and migration policy errors must
            # keep their type so the HTTP layer can return the correct status.
            with connection.transaction():
                yield connection
        finally:
            pool.putconn(connection)
