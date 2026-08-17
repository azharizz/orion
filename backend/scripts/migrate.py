"""Plan or explicitly apply additive backend migrations.

Planning is the default and never connects to the database. Applying requires
``--apply`` and ``ENABLE_MOCK_DATA=false``. There is no down command.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from orion_backend.infrastructure.cockroach import CockroachConnectionFactory
from orion_backend.infrastructure.cockroach.vector_sql import TITAN_V2_EMBEDDING_DIMENSIONS
from orion_backend.infrastructure.migrations import MigrationRunner
from orion_backend.infrastructure.settings import InfrastructureSettings


def main() -> int:
    parser = argparse.ArgumentParser(description="Plan or apply Orion additive migrations")
    parser.add_argument("--apply", action="store_true", help="perform database writes")
    args = parser.parse_args()

    settings = InfrastructureSettings.from_env()
    migrations_dir = (
        Path(__file__).resolve().parents[1]
        / "orion_backend"
        / "infrastructure"
        / "migrations"
        / "sql"
    )
    if args.apply and settings.enable_mock_data:
        raise SystemExit("refusing migration writes while ENABLE_MOCK_DATA=true")
    if args.apply and settings.embedding_dimensions is None:
        raise SystemExit("EMBEDDING_DIMENSIONS is required before applying vector migrations")
    connection_factory = CockroachConnectionFactory(settings.database_url) if args.apply else None
    runner = MigrationRunner(
        connection_factory,
        migrations_dir,
        schema=settings.database_schema,
    )
    dimensions = settings.embedding_dimensions or TITAN_V2_EMBEDDING_DIMENSIONS
    plan = runner.plan(embedding_dimensions=dimensions)
    print(json.dumps({"apply": args.apply, "plan": plan}, indent=2))
    if args.apply:
        runner.apply(embedding_dimensions=dimensions, confirm_apply=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
