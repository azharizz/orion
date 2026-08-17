"""Signed, anonymous session grants for the live Orion API.

The browser receives an opaque session identifier and an HMAC-signed token.
The signing key never leaves the server.  Tokens are deliberately stateless:
Lambda instances can verify them without a shared session table while the
durable learning state remains in CockroachDB.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta


class SessionTokenError(ValueError):
    """The supplied session token is absent, malformed, expired, or forged."""


@dataclass(frozen=True, slots=True)
class SessionGrant:
    session_id: str
    session_token: str
    expires_at: datetime


def issue_session(secret: str, *, ttl_seconds: int, now: datetime | None = None) -> SessionGrant:
    """Create one opaque session grant signed with ``secret``."""

    if not secret:
        raise SessionTokenError("session signing secret is not configured")
    if ttl_seconds <= 0:
        raise SessionTokenError("session TTL must be positive")
    issued_at = _normalise_now(now)
    expires_at = issued_at + timedelta(seconds=ttl_seconds)
    session_id = secrets.token_urlsafe(18)
    payload = {"sid": session_id, "exp": int(expires_at.timestamp())}
    encoded_payload = _encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signature = _sign(secret, encoded_payload)
    return SessionGrant(
        session_id=session_id,
        session_token=f"{encoded_payload}.{signature}",
        expires_at=expires_at,
    )


def verify_session(
    secret: str,
    session_id: str,
    token: str,
    *,
    now: datetime | None = None,
) -> bool:
    """Verify that ``token`` authorises exactly ``session_id``."""

    if not secret or not session_id or not token:
        return False
    try:
        encoded_payload, encoded_signature = token.split(".", 1)
        expected_signature = _sign(secret, encoded_payload)
        if not hmac.compare_digest(encoded_signature, expected_signature):
            return False
        payload = json.loads(_decode(encoded_payload))
        if not isinstance(payload, dict) or payload.get("sid") != session_id:
            return False
        expires_at = payload.get("exp")
        if isinstance(expires_at, bool) or not isinstance(expires_at, int):
            return False
        return int(_normalise_now(now).timestamp()) < expires_at
    except (ValueError, TypeError, UnicodeError, json.JSONDecodeError):
        return False


def _normalise_now(value: datetime | None) -> datetime:
    current = value or datetime.now(UTC)
    if current.tzinfo is None:
        return current.replace(tzinfo=UTC)
    return current.astimezone(UTC)


def _encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _decode(value: str) -> bytes:
    if not value or any(character not in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_" for character in value):
        raise SessionTokenError("session token payload is malformed")
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def _sign(secret: str, encoded_payload: str) -> str:
    if not encoded_payload:
        raise SessionTokenError("session token payload is empty")
    digest = hmac.new(secret.encode("utf-8"), encoded_payload.encode("ascii"), hashlib.sha256).digest()
    return _encode(digest)
