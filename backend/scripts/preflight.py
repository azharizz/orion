"""Run read-only CockroachDB capability checks.

Usage from ``backend/``:

    ENABLE_MOCK_DATA=true python -m scripts.preflight
    ENABLE_MOCK_DATA=false DATABASE_URL='...' python -m scripts.preflight

The second form is intentionally environment-only; credentials are never
accepted as command-line flags or printed.
"""

from __future__ import annotations

import json

from orion_backend.infrastructure.cockroach import (
    CockroachConnectionFactory,
    CockroachPreflight,
)
from orion_backend.infrastructure.settings import InfrastructureSettings


def main() -> int:
    settings = InfrastructureSettings.from_env()
    if settings.enable_mock_data:
        print(json.dumps({"mode": "mock", "runtime": settings.safe_runtime()}, indent=2))
        return 0
    factory = CockroachConnectionFactory(settings.database_url)
    report = CockroachPreflight(factory, schema=settings.database_schema).run()
    print(json.dumps(report.as_dict(), indent=2))
    return 0 if report.ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
