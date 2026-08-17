from __future__ import annotations

import os
from uuid import uuid4

import pytest

from orion_backend.application.service import OrionService
from orion_backend.config import Settings
from orion_backend.contracts.commands import CommandRequest
from orion_backend.errors import AdapterValidationError
from orion_backend.infrastructure.cockroach import (
    CockroachConnectionFactory,
    CockroachPreflight,
    CockroachSnapshotRepository,
    CockroachVectorMemoryStore,
)
from orion_backend.infrastructure.identifiers import storage_id
from orion_backend.infrastructure.migrations import MigrationRunner
from orion_backend.ports import VectorEmbedding, VectorSearchFilters


def _database_url() -> str:
    if os.getenv("RUN_ORION_COCKROACH") != "1":
        pytest.skip("set RUN_ORION_COCKROACH=1 to enable CockroachDB integration tests")
    value = os.getenv("DATABASE_URL")
    if not value:
        pytest.skip("DATABASE_URL is required for the opt-in CockroachDB test")
    return value


def test_read_only_preflight_reports_vector_capabilities() -> None:
    url = _database_url()
    report = CockroachPreflight(CockroachConnectionFactory(url)).run()
    assert report.identity
    assert report.vector_type_supported


def test_titan_v2_vector_filters_status_consent_and_tombstones() -> None:
    url = _database_url()
    if os.getenv("ORION_ALLOW_SCHEMA_WRITE") != "1":
        pytest.skip("set ORION_ALLOW_SCHEMA_WRITE=1 for additive schema/vector roundtrip")
    from pathlib import Path

    migrations = (
        Path(__file__).parents[2]
        / "orion_backend"
        / "infrastructure"
        / "migrations"
        / "sql"
    )
    factory = CockroachConnectionFactory(url)
    # Keep migration 004's legacy fixture dimension isolated from this test;
    # migration 008 owns the fixed Titan V2 VECTOR(1024) table.
    # The pre-existing legacy table is VECTOR(1536); exercise it with the
    # deployed dimension rather than assuming a fresh database can resize an
    # already-applied migration in place.
    MigrationRunner(factory, migrations).apply(embedding_dimensions=1536, confirm_apply=True)

    suffix = uuid4().hex[:10]
    learner_id = f"titan-learner-{suffix}"
    concept_id = f"titan-concept-{suffix}"
    embedding_id = f"titan-vector-{suffix}"
    hypothesis_id = f"titan-hypothesis-{suffix}"
    with factory.connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO orion.learner (learner_id) VALUES (%s)",
                (learner_id,),
            )
            cursor.execute(
                "INSERT INTO orion.concept (concept_id, concept_family, rubric_version) VALUES (%s, %s, %s)",
                (concept_id, "integration", "integration-v1"),
            )

    embedding = (1.0,) + (0.0,) * 1023
    store = CockroachVectorMemoryStore(factory, dimensions=1024)
    store.insert(
        VectorEmbedding(
            embedding_id=embedding_id,
            learner_id=learner_id,
            concept_id=concept_id,
            source_event_id="titan-event-1",
            embedding=embedding,
            embedding_model="amazon.titan-embed-text-v2:0",
            memory_status="CONFIRMED",
        )
    )
    store.insert(
        VectorEmbedding(
            embedding_id=hypothesis_id,
            learner_id=learner_id,
            concept_id=concept_id,
            source_event_id="titan-event-2",
            embedding=embedding,
            embedding_model="amazon.titan-embed-text-v2:0",
            memory_status="HYPOTHESIS",
        )
    )

    filters = VectorSearchFilters(learner_id=learner_id, concept_id=concept_id)
    result = store.search(embedding, filters)
    assert [item.embedding_id for item in result] == [embedding_id]
    assert not store.search(
        embedding,
        VectorSearchFilters(learner_id=learner_id, concept_id="other-concept"),
    )

    with factory.connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "UPDATE orion.learner SET consent_status = 'blocked' WHERE learner_id = %s",
                (learner_id,),
            )
    assert not store.search(embedding, filters)

    with factory.connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "UPDATE orion.learner SET consent_status = 'allowed' WHERE learner_id = %s",
                (learner_id,),
            )
    store.tombstone(embedding_id)
    assert not store.search(embedding, filters)
    with factory.connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT reason FROM orion.memory_tombstone WHERE embedding_id = %s",
                (embedding_id,),
            )
            assert cursor.fetchone()[0] == "direct-tombstone"


def test_vector_roundtrip_requires_explicit_schema_write_opt_in() -> None:
    url = _database_url()
    if os.getenv("ORION_ALLOW_SCHEMA_WRITE") != "1":
        pytest.skip("set ORION_ALLOW_SCHEMA_WRITE=1 for additive schema/vector roundtrip")
    from pathlib import Path

    migrations = (
        Path(__file__).parents[2]
        / "orion_backend"
        / "infrastructure"
        / "migrations"
        / "sql"
    )
    factory = CockroachConnectionFactory(url)
    MigrationRunner(factory, migrations).apply(embedding_dimensions=1536, confirm_apply=True)
    suffix = uuid4().hex[:10]
    learner_id = f"integration-learner-{suffix}"
    concept_id = f"integration-concept-{suffix}"
    embedding_id = f"integration-vector-{suffix}"
    with factory.connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO orion.learner (learner_id) VALUES (%s) ON CONFLICT (learner_id) DO NOTHING",
                (learner_id,),
            )
            cursor.execute(
                "INSERT INTO orion.concept (concept_id, concept_family, rubric_version) VALUES (%s, %s, %s) ON CONFLICT (concept_id) DO NOTHING",
                (concept_id, "integration", "integration-v1"),
            )
    store = CockroachVectorMemoryStore(factory, dimensions=1536)
    store.insert(
        VectorEmbedding(
            embedding_id=embedding_id,
            learner_id=learner_id,
            concept_id=concept_id,
            source_event_id="integration-event-1",
            embedding=(1.0,) + (0.0,) * 1535,
            embedding_model="integration-fixture",
            memory_status="CONFIRMED",
        )
    )
    result = store.search(
        (1.0,) + (0.0,) * 1535,
        VectorSearchFilters(
            learner_id=learner_id,
            concept_id=concept_id,
        ),
    )
    assert result
    assert result[0].embedding_id == embedding_id


def test_snapshot_projection_commits_vector_and_tombstone_together() -> None:
    url = _database_url()
    if os.getenv("ORION_ALLOW_SCHEMA_WRITE") != "1":
        pytest.skip("set ORION_ALLOW_SCHEMA_WRITE=1 for additive schema/vector roundtrip")
    from pathlib import Path

    migrations = (
        Path(__file__).parents[2]
        / "orion_backend"
        / "infrastructure"
        / "migrations"
        / "sql"
    )
    factory = CockroachConnectionFactory(url)
    MigrationRunner(factory, migrations).apply(embedding_dimensions=1024, confirm_apply=True)

    session_id = f"repository-session-{uuid4().hex[:10]}"
    mock_service = OrionService(settings=Settings(enable_mock_data=True))

    def dispatch(snapshot, command_id: str, command_type: str, payload: dict[str, object]):
        return mock_service.execute(
            session_id,
            CommandRequest(
                command_id=command_id,
                expected_snapshot_version=snapshot.snapshot_version,
                type=command_type,  # type: ignore[arg-type]
                payload=payload,
            ),
            command_id,
        )

    initial = mock_service.get_snapshot(session_id)
    proposed = dispatch(
        initial,
        "repository-goal",
        "propose-learning-map",
        {"displayName": "Test learner", "topic": "Causal reasoning", "outcome": "explain a claim", "audience": "a peer"},
    )
    approved = dispatch(
        proposed,
        "repository-approve",
        "approve-learning-map",
        {
            "proposalId": proposed.map_proposal.proposal_id if proposed.map_proposal else "",
            "nodes": [node.model_dump(by_alias=True) for node in proposed.learning_map.nodes],
        },
    )
    taught = dispatch(
        approved,
        "repository-attempt",
        "submit-attempt",
        {
            "responseText": "Correlation does not prove causation; I am unsure what explains both.",
            "confidence": 3,
        },
    )
    confirmed = dispatch(taught, "repository-confirm", "decide-gap", {"decision": "accept"})
    assert confirmed.active_gap is not None

    repository_learner_id = f"repository-learner-{uuid4().hex[:10]}"

    def for_repository(snapshot):
        attempt = (
            snapshot.attempt.model_copy(update={"learner_id": repository_learner_id}, deep=True)
            if snapshot.attempt
            else None
        )
        return snapshot.model_copy(
            update={"learner_id": repository_learner_id, "attempt": attempt},
            deep=True,
        )

    initial_for_repository = for_repository(initial)
    proposed_for_repository = for_repository(proposed)
    approved_for_repository = for_repository(approved)
    taught_for_repository = for_repository(taught)
    confirmed_for_repository = for_repository(confirmed)

    repository = CockroachSnapshotRepository(factory, embedding_dimensions=1024)
    saved = repository.put_initial(initial_for_repository)
    for snapshot, command_id in (
        (proposed_for_repository, "repository-goal"),
        (approved_for_repository, "repository-approve"),
        (taught_for_repository, "repository-attempt"),
    ):
        saved = repository.save_and_store_command(
            session_id,
            command_id,
            command_id,
            command_id,
            snapshot,
            saved.snapshot_version,
            command_type=command_id,
            command_payload={},
        )

    gap = confirmed_for_repository.active_gap
    assert gap is not None
    vector = VectorEmbedding(
        embedding_id=storage_id(confirmed_for_repository.learner_id, "embedding", gap.embedding_id),
        learner_id=confirmed_for_repository.learner_id,
        concept_id=confirmed_for_repository.concept.concept_id,
        source_event_id=gap.evidence_event_id,
        gap_id=storage_id(confirmed_for_repository.learner_id, "gap", gap.gap_id),
        embedding=(1.0,) + (0.0,) * 1023,
        embedding_model="amazon.titan-embed-text-v2:0",
        memory_status="CONFIRMED",
    )
    saved = repository.save_and_store_command(
        session_id,
        "repository-confirm",
        "repository-confirm",
        "repository-confirm",
        confirmed_for_repository,
        saved.snapshot_version,
        vector_record=vector,
        command_type="decide-gap",
        command_payload={"decision": "accept"},
    )
    vector_store = CockroachVectorMemoryStore(factory, dimensions=1024)
    assert vector_store.search(
        (1.0,) + (0.0,) * 1023,
        VectorSearchFilters(
            learner_id=confirmed_for_repository.learner_id,
            concept_id=confirmed_for_repository.concept.concept_id,
        ),
    )
    replayed = repository.command_result(
        session_id,
        "repository-confirm",
        "repository-confirm",
        "repository-confirm",
    )
    assert replayed is not None
    assert repository.command_id(session_id, "repository-confirm") == "repository-confirm"
    restored = CockroachSnapshotRepository(factory, embedding_dimensions=1024).get(session_id)
    assert restored is not None
    assert restored.memory_state == "confirmed"

    corrected_gap = gap.model_copy(
        update={
            "embedding_id": f"{gap.embedding_id}-corrected",
            "corrected_value": "A plausible third variable explains both outcomes.",
            "searchable": True,
        }
    )
    corrected_snapshot = confirmed_for_repository.model_copy(
        update={"active_gap": corrected_gap},
        deep=True,
    )
    corrected_vector = VectorEmbedding(
        embedding_id=storage_id(
            confirmed_for_repository.learner_id,
            "embedding",
            corrected_gap.embedding_id,
        ),
        learner_id=confirmed_for_repository.learner_id,
        concept_id=confirmed_for_repository.concept.concept_id,
        source_event_id=corrected_gap.evidence_event_id,
        gap_id=storage_id(confirmed_for_repository.learner_id, "gap", corrected_gap.gap_id),
            embedding=(0.0, 1.0) + (0.0,) * 1022,
            embedding_model="amazon.titan-embed-text-v2:0",
        memory_status="CONFIRMED",
    )
    saved = repository.save_and_store_command(
        session_id,
        "repository-correct",
        "repository-correct",
        "repository-correct",
        corrected_snapshot,
        saved.snapshot_version,
        vector_record=corrected_vector,
        vector_tombstone_id=vector.embedding_id,
        vector_tombstone_reason="correction",
        command_type="decide-gap",
        command_payload={"decision": "correct"},
    )
    corrected_results = vector_store.search(
        (0.0, 1.0) + (0.0,) * 1022,
        VectorSearchFilters(
            learner_id=confirmed_for_repository.learner_id,
            concept_id=confirmed_for_repository.concept.concept_id,
        ),
    )
    assert [item.embedding_id for item in corrected_results] == [corrected_vector.embedding_id]

    with factory.connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT reason, replacement_embedding_id FROM orion.memory_tombstone WHERE embedding_id = %s",
                (vector.embedding_id,),
            )
            assert cursor.fetchone() == ("correction", corrected_vector.embedding_id)

    forgotten = mock_service._forget(corrected_snapshot)
    saved = repository.save_and_store_command(
        session_id,
        "repository-forget",
        "repository-forget",
        "repository-forget",
        forgotten,
        saved.snapshot_version,
        vector_tombstone_id=corrected_vector.embedding_id,
        vector_tombstone_reason="forget-gap",
        command_type="forget-gap",
        command_payload={},
    )
    assert saved.memory_state == "forgotten"
    assert not vector_store.search(
        (0.0, 1.0) + (0.0,) * 1022,
        VectorSearchFilters(
            learner_id=confirmed_for_repository.learner_id,
            concept_id=confirmed_for_repository.concept.concept_id,
        ),
    )
    with factory.connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT COUNT(*) FROM orion.learning_event WHERE session_id = %s",
                (session_id,),
            )
            assert cursor.fetchone()[0] == 7
            cursor.execute(
                "SELECT COUNT(*) FROM orion.audit_event WHERE session_id = %s",
                (session_id,),
            )
            assert cursor.fetchone()[0] == 7
            cursor.execute(
                "SELECT reason FROM orion.memory_tombstone WHERE embedding_id = %s",
                (corrected_vector.embedding_id,),
            )
            assert cursor.fetchone()[0] == "forget-gap"


def test_snapshot_and_learning_event_roll_back_when_vector_write_fails() -> None:
    url = _database_url()
    if os.getenv("ORION_ALLOW_SCHEMA_WRITE") != "1":
        pytest.skip("set ORION_ALLOW_SCHEMA_WRITE=1 for additive schema/vector roundtrip")
    from pathlib import Path

    migrations = (
        Path(__file__).parents[2]
        / "orion_backend"
        / "infrastructure"
        / "migrations"
        / "sql"
    )
    factory = CockroachConnectionFactory(url)
    MigrationRunner(factory, migrations).apply(embedding_dimensions=1024, confirm_apply=True)

    session_id = f"rollback-session-{uuid4().hex[:10]}"
    service = OrionService(settings=Settings(enable_mock_data=True))
    initial = service.get_snapshot(session_id).model_copy(
        update={"learner_id": f"rollback-learner-{uuid4().hex[:10]}"},
        deep=True,
    )
    repository = CockroachSnapshotRepository(factory, embedding_dimensions=1024)
    repository.put_initial(initial)

    invalid_vector = VectorEmbedding(
        embedding_id=f"rollback-vector-{uuid4().hex[:10]}",
        learner_id=initial.learner_id,
        concept_id=initial.concept.concept_id,
        source_event_id="rollback-event",
        embedding=(1.0,),
        embedding_model="amazon.titan-embed-text-v2:0",
        memory_status="CONFIRMED",
    )

    with pytest.raises(AdapterValidationError, match="configured dimension"):
        repository.save_and_store_command(
            session_id,
            "rollback-command",
            "rollback-fingerprint",
            "rollback-command",
            initial,
            initial.snapshot_version,
            vector_record=invalid_vector,
            command_type="rollback-test",
        )

    restored = repository.get(session_id)
    assert restored is not None
    assert restored.snapshot_version == initial.snapshot_version
    with factory.connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT COUNT(*) FROM orion.learning_event WHERE session_id = %s",
                (session_id,),
            )
            assert cursor.fetchone()[0] == 1
            cursor.execute(
                "SELECT COUNT(*) FROM orion.idempotency_key WHERE learner_id = %s",
                (session_id,),
            )
            assert cursor.fetchone()[0] == 0
