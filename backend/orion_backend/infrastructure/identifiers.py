"""Stable, tenant-scoped identifiers for normalized provider projections."""

from __future__ import annotations


def storage_id(learner_id: str, kind: str, value: str) -> str:
    """Namespace provider-only primary keys without changing domain contracts."""

    if not learner_id or not kind or not value:
        raise ValueError("storage identifiers require learner, kind, and value")
    return f"{kind}:{learner_id}:{value}"
