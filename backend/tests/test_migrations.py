from __future__ import annotations

from pathlib import Path

import pytest

from orion_backend.errors import MigrationError
from orion_backend.infrastructure.migrations import (
    MigrationRunner,
    render_migration,
    split_sql_statements,
)

MIGRATION_DIR = (
    Path(__file__).parents[1]
    / "orion_backend"
    / "infrastructure"
    / "migrations"
    / "sql"
)


def test_migrations_are_ordered_and_render_only_the_dimension_placeholder() -> None:
    runner = MigrationRunner(None, MIGRATION_DIR)
    plan = runner.plan(embedding_dimensions=384)
    assert [item["version"] for item in plan] == [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
    embedding_sql = (MIGRATION_DIR / "004_create_embedding_table.sql").read_text()
    rendered = render_migration(embedding_sql, embedding_dimensions=384)
    assert "VECTOR(384)" in rendered
    assert "{{" not in rendered


def test_titan_v2_migration_is_additive_and_fixed_to_1024() -> None:
    source = (MIGRATION_DIR / "008_create_learning_events_tombstones_and_titan_memory.sql").read_text()
    rendered = render_migration(source, embedding_dimensions=1536)

    assert "learning_event" in rendered
    assert "memory_tombstone" in rendered
    assert "memory_embedding_titan_v2" in rendered
    assert "VECTOR(1024)" in rendered
    assert "amazon.titan-embed-text-v2:0" in rendered
    assert "VECTOR(1536)" not in rendered


def test_openrouter_embedding_migration_preserves_titan_and_allows_active_model() -> None:
    source = (MIGRATION_DIR / "009_allow_openrouter_embedding_model.sql").read_text()
    rendered = render_migration(source, embedding_dimensions=1024, schema="orion")

    assert "DROP CONSTRAINT IF EXISTS titan_v2_embedding_model_check" in rendered
    assert "amazon.titan-embed-text-v2:0" in rendered
    assert "openai/text-embedding-3-small" in rendered
    assert "VECTOR(1024)" not in rendered


def test_learner_display_name_migration_is_additive() -> None:
    source = (MIGRATION_DIR / "010_add_learner_display_name.sql").read_text()
    rendered = render_migration(source, embedding_dimensions=1024, schema="orion")

    assert rendered.strip() == "ALTER TABLE orion.learner\n    ADD COLUMN IF NOT EXISTS display_name STRING NULL;"


def test_reset_audit_migration_is_non_identifying_and_additive() -> None:
    source = (MIGRATION_DIR / "011_create_reset_audit_table.sql").read_text()
    rendered = render_migration(source, embedding_dimensions=1024, schema="orion")

    assert "CREATE TABLE IF NOT EXISTS orion.reset_audit" in rendered
    assert "learner_id" not in rendered
    assert "session_id" not in rendered


def test_migration_schema_is_validated_and_rendered() -> None:
    rendered = render_migration(
        "CREATE TABLE {{SCHEMA}}.learner (id STRING);",
        embedding_dimensions=384,
        schema="custom_orion",
    )
    assert rendered == "CREATE TABLE custom_orion.learner (id STRING);"

    with pytest.raises(MigrationError, match="schema"):
        render_migration(
            "CREATE TABLE {{SCHEMA}}.learner (id STRING);",
            embedding_dimensions=384,
            schema="orion;DROP SCHEMA public",
        )


def test_migrations_contain_no_destructive_operations() -> None:
    runner = MigrationRunner(None, MIGRATION_DIR)
    runner.plan(embedding_dimensions=3)
    for path in MIGRATION_DIR.glob("*.sql"):
        source = path.read_text().lower()
        assert "drop schema" not in source
        assert "drop table" not in source
        assert "truncate " not in source


def test_sql_splitter_respects_quoted_semicolons() -> None:
    statements = split_sql_statements("INSERT INTO x VALUES ('a;b'); SELECT 1;")
    assert statements == ["INSERT INTO x VALUES ('a;b')", "SELECT 1"]


def test_unsupported_placeholder_is_rejected() -> None:
    with pytest.raises(MigrationError, match="unsupported"):
        render_migration("CREATE TABLE x (n INT {{SECRET}});", embedding_dimensions=3)


def test_apply_interpolates_the_configured_schema_for_migration_records(tmp_path: Path) -> None:
    migration_dir = tmp_path / "migrations"
    migration_dir.mkdir()
    (migration_dir / "001_create_fixture.sql").write_text(
        "CREATE TABLE {{SCHEMA}}.fixture (id INT);", encoding="utf-8"
    )

    class RecordingCursor:
        def __init__(self) -> None:
            self.statements: list[str] = []
            self._rows: list[tuple[str, ...]] = []

        def execute(self, statement: str, params: object = None) -> None:
            del params
            self.statements.append(statement)
            if statement.startswith("SELECT version, checksum"):
                self._rows = []
            elif statement.startswith("SHOW CLUSTER SETTING"):
                self._rows = [("true",)]

        def fetchall(self) -> list[tuple[str, ...]]:
            return self._rows

        def fetchone(self) -> tuple[str, ...]:
            return self._rows[0]

        def __enter__(self) -> RecordingCursor:
            return self

        def __exit__(self, *args: object) -> None:
            return None

    class RecordingConnection:
        def __init__(self, cursor: RecordingCursor) -> None:
            self._cursor = cursor

        def __enter__(self) -> RecordingConnection:
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def cursor(self) -> RecordingCursor:
            return self._cursor

    class RecordingFactory:
        def __init__(self) -> None:
            self.cursor = RecordingCursor()

        def connection(self) -> RecordingConnection:
            return RecordingConnection(self.cursor)

    factory = RecordingFactory()
    MigrationRunner(factory, migration_dir, schema="orion").apply(
        embedding_dimensions=3,
        confirm_apply=True,
    )

    migration_records = [
        statement
        for statement in factory.cursor.statements
        if "schema_migrations" in statement and "INSERT INTO" in statement
    ]
    assert migration_records
    assert "orion.schema_migrations" in migration_records[0]
    assert "{self._schema}" not in migration_records[0]
