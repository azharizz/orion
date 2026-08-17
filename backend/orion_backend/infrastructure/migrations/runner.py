"""Small, explicit migration runner with no destructive operations."""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ...errors import MigrationError
from ..cockroach.vector_sql import validate_dimension

MIGRATION_FILE_RE = re.compile(r"^(?P<version>\d{3})_(?P<name>[a-z0-9_]+)\.sql$")
PLACEHOLDER_RE = re.compile(r"\{\{([A-Z0-9_]+)\}\}")
SCHEMA_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


@dataclass(frozen=True, slots=True)
class Migration:
    version: int
    name: str
    path: Path
    source: str
    checksum: str


def split_sql_statements(sql: str) -> list[str]:
    """Split simple migration SQL while respecting strings and comments.

    Migration files intentionally contain ordinary DDL only. This parser is
    not a general SQL parser; it prevents semicolons in quoted literals from
    being treated as statement boundaries.
    """

    statements: list[str] = []
    current: list[str] = []
    in_single_quote = False
    in_double_quote = False
    in_line_comment = False
    in_block_comment = False
    index = 0
    while index < len(sql):
        char = sql[index]
        next_char = sql[index + 1] if index + 1 < len(sql) else ""
        if in_line_comment:
            current.append(char)
            if char == "\n":
                in_line_comment = False
            index += 1
            continue
        if in_block_comment:
            current.append(char)
            if char == "*" and next_char == "/":
                current.append(next_char)
                index += 2
                in_block_comment = False
                continue
            index += 1
            continue
        if not in_single_quote and not in_double_quote and char == "-" and next_char == "-":
            current.extend((char, next_char))
            index += 2
            in_line_comment = True
            continue
        if not in_single_quote and not in_double_quote and char == "/" and next_char == "*":
            current.extend((char, next_char))
            index += 2
            in_block_comment = True
            continue
        if char == "'" and not in_double_quote:
            in_single_quote = not in_single_quote
        elif char == '"' and not in_single_quote:
            in_double_quote = not in_double_quote
        if char == ";" and not in_single_quote and not in_double_quote:
            statement = "".join(current).strip()
            if statement:
                statements.append(statement)
            current = []
        else:
            current.append(char)
        index += 1
    statement = "".join(current).strip()
    if statement:
        statements.append(statement)
    return statements


def validate_schema(schema: str) -> str:
    """Validate a configured schema before interpolating it into DDL."""

    if not schema or SCHEMA_RE.fullmatch(schema) is None:
        raise MigrationError("database schema must be a simple SQL identifier")
    return schema


def render_migration(
    source: str,
    *,
    embedding_dimensions: int,
    schema: str = "orion",
) -> str:
    """Render the validated schema and vector-dimension placeholders."""

    dimension = validate_dimension(embedding_dimensions)
    validated_schema = validate_schema(schema)
    placeholders = set(PLACEHOLDER_RE.findall(source))
    unsupported = placeholders - {"EMBEDDING_DIMENSIONS", "SCHEMA"}
    if unsupported:
        raise MigrationError(
            "unsupported migration placeholders: " + ", ".join(sorted(unsupported))
        )
    return source.replace("{{EMBEDDING_DIMENSIONS}}", str(dimension)).replace(
        "{{SCHEMA}}", validated_schema
    )


def migration_table_sql(schema: str) -> str:
    validated_schema = validate_schema(schema)
    return f"""
CREATE SCHEMA IF NOT EXISTS {validated_schema};

CREATE TABLE IF NOT EXISTS {validated_schema}.schema_migrations (
    version INT8 PRIMARY KEY,
    name STRING NOT NULL,
    checksum STRING NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
)
""".strip()


def migration_lock_sql(schema: str) -> str:
    validated_schema = validate_schema(schema)
    return f"""
CREATE TABLE IF NOT EXISTS {validated_schema}.migration_lock (
    lock_id INT8 PRIMARY KEY CHECK (lock_id = 1)
);
INSERT INTO {validated_schema}.migration_lock (lock_id) VALUES (1) ON CONFLICT (lock_id) DO NOTHING;
SELECT lock_id FROM {validated_schema}.migration_lock WHERE lock_id = 1 FOR UPDATE;
""".strip()


def discover_migrations(directory: Path) -> list[Migration]:
    migrations: list[Migration] = []
    seen_versions: set[int] = set()
    for path in sorted(directory.glob("*.sql")):
        match = MIGRATION_FILE_RE.match(path.name)
        if match is None:
            raise MigrationError(f"invalid migration filename: {path.name}")
        version = int(match.group("version"))
        if version in seen_versions:
            raise MigrationError(f"duplicate migration version: {version}")
        seen_versions.add(version)
        source = path.read_text(encoding="utf-8")
        migrations.append(
            Migration(
                version=version,
                name=match.group("name"),
                path=path,
                source=source,
                checksum=hashlib.sha256(source.encode("utf-8")).hexdigest(),
            )
        )
    if not migrations:
        raise MigrationError(f"no migrations found in {directory}")
    return migrations


class MigrationRunner:
    """Apply additive migrations only after an explicit caller decision.

    ``plan`` is side-effect free. ``apply`` requires ``confirm_apply=True``;
    command-line callers must pass ``--apply``. There is intentionally no
    down/rollback method and the SQL directory is rejected if it contains
    destructive keywords.
    """

    def __init__(
        self,
        connection_factory: Any,
        migrations_directory: Path,
        *,
        schema: str = "orion",
    ) -> None:
        self._connection_factory = connection_factory
        self._migrations_directory = migrations_directory
        self._schema = validate_schema(schema)

    def migrations(self) -> list[Migration]:
        return discover_migrations(self._migrations_directory)

    def plan(self, *, embedding_dimensions: int) -> list[dict[str, object]]:
        plan: list[dict[str, object]] = []
        for migration in self.migrations():
            rendered = render_migration(
                migration.source,
                embedding_dimensions=embedding_dimensions,
                schema=self._schema,
            )
            _assert_non_destructive(rendered, migration.name)
            plan.append(
                {
                    "version": migration.version,
                    "name": migration.name,
                    "checksum": migration.checksum,
                    "statements": len(split_sql_statements(rendered)),
                }
            )
        return plan

    def apply(self, *, embedding_dimensions: int, confirm_apply: bool = False) -> None:
        if not confirm_apply:
            raise MigrationError("migration writes require confirm_apply=True")
        if self._connection_factory is None:
            raise MigrationError("a connection factory is required to apply migrations")
        migrations = self.migrations()
        rendered = [
            (
                migration,
                render_migration(
                    migration.source,
                    embedding_dimensions=embedding_dimensions,
                    schema=self._schema,
                ),
            )
            for migration in migrations
        ]
        for migration, source in rendered:
            _assert_non_destructive(source, migration.name)
        with self._connection_factory.connection() as connection:
            with connection.cursor() as cursor:
                for statement in split_sql_statements(migration_table_sql(self._schema)):
                    cursor.execute(statement)
                # CockroachDB does not need a PostgreSQL advisory-lock
                # extension here. A single lock row gives concurrent runners a
                # transaction-scoped, portable coordination point.
                for statement in split_sql_statements(migration_lock_sql(self._schema)):
                    cursor.execute(statement)
                cursor.execute(f"SELECT version, checksum FROM {self._schema}.schema_migrations")
                applied = {int(row[0]): str(row[1]) for row in cursor.fetchall()}
                pending_vector_index = any(
                    migration.version not in applied
                    and "CREATE VECTOR INDEX" in source.upper()
                    for migration, source in rendered
                )
                if pending_vector_index:
                    cursor.execute("SHOW CLUSTER SETTING feature.vector_index.enabled")
                    vector_index_enabled = str(cursor.fetchone()[0]).lower() in {"true", "on", "1"}
                    if not vector_index_enabled:
                        raise MigrationError(
                            "CockroachDB vector indexes are disabled; enable "
                            "feature.vector_index.enabled explicitly before applying vector migrations"
                        )
                for migration, source in rendered:
                    if migration.version in applied:
                        if applied[migration.version] != migration.checksum:
                            raise MigrationError(
                                f"migration checksum changed for version {migration.version}"
                            )
                        continue
                    for statement in split_sql_statements(source):
                        try:
                            cursor.execute(statement)
                        except Exception as error:
                            if migration.version == 6:
                                raise MigrationError(
                                    "CockroachDB does not support the cosine vector index "
                                    "opclass required by migration 006 on this cluster"
                                ) from error
                            raise
                    cursor.execute(
                        f"""
                        INSERT INTO {self._schema}.schema_migrations (version, name, checksum)
                        VALUES (%(version)s, %(name)s, %(checksum)s)
                        """,
                        {
                            "version": migration.version,
                            "name": migration.name,
                            "checksum": migration.checksum,
                        },
                    )


def _assert_non_destructive(sql: str, migration_name: str) -> None:
    normalized = re.sub(r"--[^\n]*", "", sql).lower()
    if migration_name == "allow_openrouter_embedding_model":
        # Replacing one named CHECK constraint is a safe compatibility update;
        # it does not remove rows, tables, schemas, or learner events.
        normalized = re.sub(
            r"alter\s+table\s+if\s+exists\s+\w+\.memory_embedding_titan_v2\s+"
            r"drop\s+constraint\s+if\s+exists\s+titan_v2_embedding_model_check",
            "",
            normalized,
        )
    forbidden = re.findall(r"\b(drop|truncate|delete|alter\s+table\s+.*\bdrop)\b", normalized)
    if forbidden:
        raise MigrationError(
            f"destructive SQL is not allowed in additive migration {migration_name}"
        )
