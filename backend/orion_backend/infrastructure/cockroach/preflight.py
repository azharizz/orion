"""Read-only CockroachDB capability checks."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from ...errors import InfrastructureError
from .connection import CockroachConnectionFactory

READ_ONLY_PROBES = {
    "identity": "SELECT version(), current_database(), current_user, current_schema()",
    "vector_type": "SELECT '[1.0, 0.0, 0.0]'::VECTOR(3) <=> '[0.0, 1.0, 0.0]'::VECTOR(3)",
    "vector_index_setting": "SHOW CLUSTER SETTING feature.vector_index.enabled",
    "orion_schema": """
        SELECT EXISTS (
            SELECT 1
            FROM information_schema.schemata
            WHERE schema_name = 'orion'
        )
    """.strip(),
    "titan_v2_table": """
        SELECT EXISTS (
            SELECT 1
            FROM information_schema.tables
            WHERE table_schema = 'orion'
              AND table_name = 'memory_embedding_titan_v2'
        )
    """.strip(),
}
SCHEMA_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


@dataclass(slots=True)
class PreflightReport:
    ok: bool = False
    identity: dict[str, str] = field(default_factory=dict)
    vector_type_supported: bool = False
    vector_index_setting: str | None = None
    orion_schema_exists: bool = False
    titan_v2_table_exists: bool = False
    errors: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, object]:
        return {
            "ok": self.ok,
            "identity": dict(self.identity),
            "vector_type_supported": self.vector_type_supported,
            "vector_index_setting": self.vector_index_setting,
            "orion_schema_exists": self.orion_schema_exists,
            "titan_v2_table_exists": self.titan_v2_table_exists,
            "errors": list(self.errors),
        }


class CockroachPreflight:
    """Run capability probes without creating schemas or changing settings."""

    def __init__(self, connection_factory: CockroachConnectionFactory, *, schema: str = "orion") -> None:
        if not schema or SCHEMA_RE.fullmatch(schema) is None:
            raise ValueError("database schema must be a simple SQL identifier")
        self._connection_factory = connection_factory
        self._schema = schema

    @staticmethod
    def _fetchone(cursor: Any) -> Any:
        row = cursor.fetchone()
        if row is None:
            raise InfrastructureError("CockroachDB probe returned no row")
        return row

    def run(self) -> PreflightReport:
        report = PreflightReport()
        try:
            with self._connection_factory.connection() as connection:
                with connection.cursor() as cursor:
                    try:
                        cursor.execute(READ_ONLY_PROBES["identity"])
                        row = self._fetchone(cursor)
                        report.identity = {
                            "version": str(row[0]),
                            "database": str(row[1]),
                            "user": str(row[2]),
                            "schema": str(row[3]),
                        }
                    except Exception:
                        report.errors.append("identity probe failed")

                    try:
                        cursor.execute(READ_ONLY_PROBES["vector_type"])
                        self._fetchone(cursor)
                        report.vector_type_supported = True
                    except Exception:
                        report.errors.append("VECTOR type probe failed")

                    try:
                        cursor.execute(READ_ONLY_PROBES["vector_index_setting"])
                        row = self._fetchone(cursor)
                        report.vector_index_setting = str(row[0])
                        if report.vector_index_setting.lower() not in {"true", "on", "1"}:
                            report.errors.append("vector index feature is disabled")
                    except Exception:
                        # Older clusters may not expose the setting. This is a
                        # visible capability gap, never an instruction to enable it.
                        report.errors.append("vector index setting probe unavailable")

                    try:
                        cursor.execute(
                            READ_ONLY_PROBES["orion_schema"].replace("'orion'", f"'{self._schema}'")
                        )
                        row = self._fetchone(cursor)
                        report.orion_schema_exists = bool(row[0])
                    except Exception:
                        report.errors.append("orion schema probe failed")
                    try:
                        cursor.execute(
                            READ_ONLY_PROBES["titan_v2_table"].replace(
                                "'orion'", f"'{self._schema}'"
                            )
                        )
                        row = self._fetchone(cursor)
                        report.titan_v2_table_exists = bool(row[0])
                        if not report.titan_v2_table_exists:
                            report.errors.append("Titan V2 memory table is missing")
                    except Exception:
                        report.errors.append("Titan V2 memory table probe failed")
        except Exception:
            report.errors.append("CockroachDB connection failed")
        report.ok = (
            report.vector_type_supported
            and report.vector_index_setting is not None
            and report.titan_v2_table_exists
            and not report.errors
        )
        return report
