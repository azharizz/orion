"""CockroachDB session projection and idempotency repository.

The browser never receives this repository. It stores the validated snapshot as
an append-friendly JSON projection while the additive migrations keep the
learner, map, attempt, gap, embedding, and audit tables available for durable
querying. Domain writes are performed by the application service; this
repository only owns optimistic concurrency and replay safety.
"""

from __future__ import annotations

import hashlib
import json
import secrets
from typing import Any

from ...contracts.models import Passport, Snapshot, model_payload
from ...contracts.reset import LearnerEraseResult
from ...errors import (
    AdapterValidationError,
    InfrastructureError,
    InfrastructureUnavailableError,
)
from ...infrastructure.mock_repository import IdempotencyConflict, SnapshotConflict
from ...ports import EvaluationJob, ObjectStore, VectorEmbedding
from ..identifiers import storage_id
from .connection import CockroachConnectionFactory
from .vector_sql import (
    build_embedding_insert_sql,
    build_embedding_tombstone_sql,
    build_memory_tombstone_insert_sql,
    embedding_table_for_dimensions,
    validate_vector,
    vector_literal,
)


def _schema_identifier(value: str) -> str:
    if not value or not value.isidentifier():
        raise AdapterValidationError("database schema must be a simple SQL identifier")
    return value


class CockroachSnapshotRepository:
    """Persist validated session snapshots without exposing credentials."""

    def __init__(
        self,
        connection_factory: CockroachConnectionFactory,
        *,
        schema: str = "orion",
        embedding_dimensions: int | None = None,
    ) -> None:
        self._connection_factory = connection_factory
        self._schema = _schema_identifier(schema)
        self._embedding_dimensions = embedding_dimensions
        self._embedding_table = (
            embedding_table_for_dimensions(embedding_dimensions)
            if embedding_dimensions is not None
            else None
        )

    def get(self, session_id: str) -> Snapshot | None:
        with self._connection_factory.connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"SELECT snapshot_payload FROM {self._schema}.session_snapshot WHERE session_id = %(session_id)s",
                    {"session_id": session_id},
                )
                row = cursor.fetchone()
        if row is None:
            return None
        return Snapshot.model_validate(_json_value(row[0]))

    def get_evaluation_job(self, job_id: str) -> EvaluationJob | None:
        with self._connection_factory.connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"""
                    SELECT job_id, session_id, learner_id, idempotency_key,
                           command_id, command_fingerprint,
                           expected_snapshot_version, command_payload,
                           status, error_message, updated_at
                    FROM {self._schema}.evaluation_job
                    WHERE job_id = %(job_id)s
                    """,
                    {"job_id": job_id},
                )
                row = cursor.fetchone()
        return _evaluation_job_from_row(row) if row is not None else None

    def claim_evaluation_job(self, job_id: str) -> EvaluationJob | None:
        """Claim queued work once; duplicate Lambda deliveries are harmless."""

        with self._connection_factory.connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"""
                    UPDATE {self._schema}.evaluation_job
                    SET status = 'running', updated_at = now()
                    WHERE job_id = %(job_id)s AND status = 'queued'
                    """,
                    {"job_id": job_id},
                )
                if cursor.rowcount != 1:
                    return None
                cursor.execute(
                    f"""
                    SELECT job_id, session_id, learner_id, idempotency_key,
                           command_id, command_fingerprint,
                           expected_snapshot_version, command_payload,
                           status, error_message, updated_at
                    FROM {self._schema}.evaluation_job
                    WHERE job_id = %(job_id)s
                    """,
                    {"job_id": job_id},
                )
                row = cursor.fetchone()
        return _evaluation_job_from_row(row) if row is not None else None

    def erase_session(
        self,
        session_id: str,
        *,
        object_store: ObjectStore | None,
    ) -> LearnerEraseResult:
        """Erase one learner partition with a recoverable cross-store boundary.

        S3 and CockroachDB cannot share a transaction. The first transaction
        marks the learner's manifests as ``DELETING`` before any S3 call. S3
        version deletion is then attempted idempotently, followed by a second
        SQL transaction that removes the relational partition. If that second
        transaction fails, the manifests and snapshot remain as a durable
        recovery marker; a later reset retries the object versions and can
        finish the SQL deletion without reporting a false success.
        """

        if not session_id:
            raise AdapterValidationError("session id is required for learner reset")

        prepared = self._prepare_session_erase(session_id)
        if prepared is None:
            return LearnerEraseResult(deleted_artifact_count=0)
        learner_id, artifact_refs = prepared

        if artifact_refs and object_store is None:
            self._mark_artifact_deletion_failed(learner_id)
            raise AdapterValidationError(
                "object store is required to erase learner artifacts"
            )

        if object_store is not None:
            try:
                for object_key, version_id in artifact_refs:
                    object_store.delete_artifact(object_key, version_id=version_id)
            except Exception as error:
                self._mark_artifact_deletion_failed(learner_id)
                raise InfrastructureUnavailableError(
                    "versioned artifact deletion failed; learner data was not erased"
                ) from error

        try:
            return self._complete_session_erase(
                session_id,
                learner_id=learner_id,
                artifact_count=len(artifact_refs),
            )
        except InfrastructureError:
            raise
        except Exception as error:
            raise InfrastructureUnavailableError(
                "learner reset incomplete; relational deletion was rolled back and is recoverable"
            ) from error

    def _prepare_session_erase(
        self,
        session_id: str,
    ) -> tuple[str, list[tuple[str, str]]] | None:
        """Persist the cross-store deletion marker before touching S3."""

        with self._connection_factory.connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"""
                    SELECT learner_id
                    FROM {self._schema}.session_snapshot
                    WHERE session_id = %(session_id)s
                    FOR UPDATE
                    """,
                    {"session_id": session_id},
                )
                snapshot_row = cursor.fetchone()
                if snapshot_row is None:
                    return None
                learner_id = str(snapshot_row[0])

                cursor.execute(
                    f"""
                    SELECT DISTINCT object_key, object_version_id
                    FROM {self._schema}.artifact_manifest
                    WHERE learner_id = %(learner_id)s
                      AND object_key <> ''
                      AND object_version_id IS NOT NULL
                      AND object_version_id NOT IN ('', 'null')
                    """,
                    {"learner_id": learner_id},
                )
                artifact_rows = cursor.fetchall()
                artifact_refs = [
                    (str(row[0]), str(row[1]))
                    for row in artifact_rows
                    if row[0] and row[1]
                ]
                cursor.execute(
                    f"""
                    UPDATE {self._schema}.artifact_manifest
                    SET artifact_status = 'DELETING',
                        failure_message = NULL
                    WHERE learner_id = %(learner_id)s
                    """,
                    {"learner_id": learner_id},
                )
                return learner_id, artifact_refs

    def _mark_artifact_deletion_failed(self, learner_id: str) -> None:
        """Leave an explicit retry marker when S3 cleanup cannot finish."""

        try:
            with self._connection_factory.connection() as connection:
                with connection.cursor() as cursor:
                    cursor.execute(
                        f"""
                        UPDATE {self._schema}.artifact_manifest
                        SET artifact_status = 'DELETE_FAILED',
                            failure_message = 'learner reset requires retry'
                        WHERE learner_id = %(learner_id)s
                        """,
                        {"learner_id": learner_id},
                    )
        except Exception:
            # The original failure remains the public error. A future reset
            # still discovers the snapshot and retries from the manifest.
            return

    def _complete_session_erase(
        self,
        session_id: str,
        *,
        learner_id: str,
        artifact_count: int,
    ) -> LearnerEraseResult:
        """Delete the relational partition and write the anonymous marker."""

        with self._connection_factory.connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"""
                    SELECT learner_id
                    FROM {self._schema}.session_snapshot
                    WHERE session_id = %(session_id)s
                    FOR UPDATE
                    """,
                    {"session_id": session_id},
                )
                snapshot_row = cursor.fetchone()
                if snapshot_row is None:
                    # A concurrent retry may have completed the reset while
                    # this request was deleting S3 versions. It is safe and
                    # idempotent to report no additional artifacts here.
                    return LearnerEraseResult(deleted_artifact_count=0)
                if str(snapshot_row[0]) != learner_id:
                    raise InfrastructureUnavailableError(
                        "learner reset ownership changed; learner data was not erased"
                    )

                deletion_statements = (
                    f"DELETE FROM {self._schema}.intervention WHERE gap_id IN "
                    f"(SELECT gap_id FROM {self._schema}.learning_gap WHERE learner_id = %(learner_id)s)",
                    f"DELETE FROM {self._schema}.memory_tombstone WHERE learner_id = %(learner_id)s",
                    f"DELETE FROM {self._schema}.memory_embedding_titan_v2 WHERE learner_id = %(learner_id)s",
                    f"DELETE FROM {self._schema}.memory_embedding WHERE learner_id = %(learner_id)s",
                    f"DELETE FROM {self._schema}.learning_gap WHERE learner_id = %(learner_id)s",
                    f"DELETE FROM {self._schema}.evaluation_proposal WHERE attempt_id IN "
                    f"(SELECT attempt_id FROM {self._schema}.teach_back_attempt WHERE learner_id = %(learner_id)s)",
                    f"DELETE FROM {self._schema}.teach_back_attempt WHERE learner_id = %(learner_id)s",
                    f"DELETE FROM {self._schema}.learning_map_relationship WHERE map_id IN "
                    f"(SELECT map_id FROM {self._schema}.learning_map_revision WHERE goal_id IN "
                    f"(SELECT goal_id FROM {self._schema}.learning_goal WHERE learner_id = %(learner_id)s))",
                    f"DELETE FROM {self._schema}.learning_map_node WHERE map_id IN "
                    f"(SELECT map_id FROM {self._schema}.learning_map_revision WHERE goal_id IN "
                    f"(SELECT goal_id FROM {self._schema}.learning_goal WHERE learner_id = %(learner_id)s))",
                    f"DELETE FROM {self._schema}.learning_map_revision WHERE goal_id IN "
                    f"(SELECT goal_id FROM {self._schema}.learning_goal WHERE learner_id = %(learner_id)s)",
                    f"DELETE FROM {self._schema}.mission_projection WHERE learner_id = %(learner_id)s",
                    f"DELETE FROM {self._schema}.artifact_manifest WHERE learner_id = %(learner_id)s",
                    f"DELETE FROM {self._schema}.learning_event WHERE learner_id = %(learner_id)s",
                    f"DELETE FROM {self._schema}.audit_event WHERE learner_id = %(learner_id)s",
                    # The legacy table calls this partition column
                    # ``learner_id``, but command idempotency rows are keyed
                    # by the actual session_id. Deleting by the derived
                    # learner id leaves learner-bearing command payloads.
                    f"DELETE FROM {self._schema}.evaluation_job WHERE session_id = %(session_id)s",
                    f"DELETE FROM {self._schema}.idempotency_key WHERE learner_id = %(session_id)s",
                    f"DELETE FROM {self._schema}.session_snapshot WHERE session_id = %(session_id)s",
                    f"DELETE FROM {self._schema}.learning_goal WHERE learner_id = %(learner_id)s",
                    f"DELETE FROM {self._schema}.learner WHERE learner_id = %(learner_id)s",
                )
                params = {"learner_id": learner_id, "session_id": session_id}
                for statement in deletion_statements:
                    cursor.execute(statement, params)
                cursor.execute(
                    f"""
                    INSERT INTO {self._schema}.reset_audit
                        (reset_id, deleted_artifact_count)
                    VALUES (%(reset_id)s, %(deleted_artifact_count)s)
                    """,
                    {
                        "reset_id": secrets.token_urlsafe(18),
                        "deleted_artifact_count": artifact_count,
                    },
                )
                return LearnerEraseResult(deleted_artifact_count=artifact_count)

    def put_initial(self, snapshot: Snapshot) -> Snapshot:
        payload = model_payload(snapshot)
        with self._connection_factory.connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"""
                    INSERT INTO {self._schema}.session_snapshot
                        (session_id, learner_id, snapshot_version, snapshot_payload)
                    VALUES (%(session_id)s, %(learner_id)s, %(snapshot_version)s, %(snapshot_payload)s)
                    ON CONFLICT (session_id) DO NOTHING
                    """,
                    {
                        "session_id": snapshot.session_id,
                        "learner_id": snapshot.learner_id,
                        "snapshot_version": snapshot.snapshot_version,
                        "snapshot_payload": json.dumps(payload),
                    },
                )
                if cursor.rowcount == 1:
                    event_id = self._learning_event_id(snapshot)
                    self._persist_normalized(cursor, snapshot, learning_event_id=event_id)
                    self._persist_learning_event(
                        cursor,
                        snapshot,
                        event_id=event_id,
                        idempotency_key="initial",
                        command_id="initial",
                        command_type="session-initialized",
                        input_hash=None,
                        command_payload={},
                    )
        return self.get(snapshot.session_id) or snapshot

    def save(self, snapshot: Snapshot, expected_version: int) -> Snapshot:
        next_version = expected_version + 1
        saved = snapshot.model_copy(update={"snapshot_version": next_version}, deep=True)
        payload = model_payload(saved)
        with self._connection_factory.connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"""
                    UPDATE {self._schema}.session_snapshot
                    SET learner_id = %(learner_id)s,
                        snapshot_version = %(next_version)s,
                        snapshot_payload = %(snapshot_payload)s,
                        updated_at = now()
                    WHERE session_id = %(session_id)s
                      AND snapshot_version = %(expected_version)s
                    """,
                    {
                        "session_id": saved.session_id,
                        "learner_id": saved.learner_id,
                        "next_version": next_version,
                        "expected_version": expected_version,
                        "snapshot_payload": json.dumps(payload),
                    },
                )
                if cursor.rowcount != 1:
                    cursor.execute(
                        f"SELECT snapshot_version FROM {self._schema}.session_snapshot WHERE session_id = %(session_id)s",
                        {"session_id": saved.session_id},
                    )
                    row = cursor.fetchone()
                    actual = int(row[0]) if row is not None else 0
                    raise SnapshotConflict(expected_version, actual)
                event_id = self._learning_event_id(saved)
                self._persist_learning_event(
                    cursor,
                    saved,
                    event_id=event_id,
                    idempotency_key=f"snapshot:{saved.snapshot_version}",
                    command_id=f"snapshot:{saved.snapshot_version}",
                    command_type="snapshot-save",
                    input_hash=None,
                    command_payload={"expectedSnapshotVersion": expected_version},
                )
                self._persist_normalized(cursor, saved, learning_event_id=event_id)
        return saved

    def save_and_store_command(
        self,
        session_id: str,
        key: str,
        fingerprint: str,
        command_id: str,
        snapshot: Snapshot,
        expected_version: int,
        vector_record: VectorEmbedding | None = None,
        vector_tombstone_id: str | None = None,
        vector_tombstone_reason: str = "command",
        command_type: str = "snapshot-save",
        command_payload: dict[str, object] | None = None,
        evaluation_job: EvaluationJob | None = None,
        evaluation_job_status: str | None = None,
        evaluation_job_error: str | None = None,
        event_idempotency_key: str | None = None,
        event_command_id: str | None = None,
    ) -> Snapshot:
        """Persist a projection, idempotency response, and optional job state.

        Queue creation and worker completion use this same transaction so the
        API cannot expose a pending job without its durable work envelope, and
        a worker cannot expose a completed snapshot while the job still looks
        queued.
        """

        next_version = expected_version + 1
        saved = snapshot.model_copy(update={"snapshot_version": next_version}, deep=True)
        payload = model_payload(saved)
        with self._connection_factory.connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"""
                    UPDATE {self._schema}.session_snapshot
                    SET learner_id = %(learner_id)s,
                        snapshot_version = %(next_version)s,
                        snapshot_payload = %(snapshot_payload)s,
                        updated_at = now()
                    WHERE session_id = %(session_id)s
                      AND snapshot_version = %(expected_version)s
                    """,
                    {
                        "session_id": session_id,
                        "learner_id": saved.learner_id,
                        "next_version": next_version,
                        "expected_version": expected_version,
                        "snapshot_payload": json.dumps(payload),
                    },
                )
                if cursor.rowcount != 1:
                    cursor.execute(
                        f"SELECT snapshot_version FROM {self._schema}.session_snapshot WHERE session_id = %(session_id)s",
                        {"session_id": session_id},
                    )
                    row = cursor.fetchone()
                    actual = int(row[0]) if row is not None else 0
                    raise SnapshotConflict(expected_version, actual)
                event_id = self._learning_event_id(saved)
                self._persist_learning_event(
                    cursor,
                    saved,
                    event_id=event_id,
                    idempotency_key=event_idempotency_key or key,
                    command_id=event_command_id or command_id,
                    command_type=command_type,
                    input_hash=fingerprint,
                    command_payload=command_payload or {},
                )
                self._persist_normalized(cursor, saved, learning_event_id=event_id)
                if vector_record is not None:
                    self._insert_vector(cursor, vector_record)
                if vector_tombstone_id is not None:
                    self._tombstone_vector(
                        cursor,
                        vector_tombstone_id,
                        replacement_embedding_id=(
                            vector_record.embedding_id if vector_record is not None else None
                        ),
                        reason=vector_tombstone_reason,
                    )
                if evaluation_job is not None:
                    cursor.execute(
                        f"""
                        INSERT INTO {self._schema}.evaluation_job
                            (job_id, session_id, learner_id, idempotency_key,
                             command_id, command_fingerprint,
                             expected_snapshot_version, command_payload, status,
                             error_message)
                        VALUES (%(job_id)s, %(session_id)s, %(learner_id)s,
                                %(idempotency_key)s, %(command_id)s,
                                %(command_fingerprint)s,
                                %(expected_snapshot_version)s,
                                CAST(%(command_payload)s AS JSONB),
                                %(status)s, %(error_message)s)
                        ON CONFLICT (job_id) DO NOTHING
                        """,
                        {
                            "job_id": evaluation_job.job_id,
                            "session_id": evaluation_job.session_id,
                            "learner_id": evaluation_job.learner_id,
                            "idempotency_key": evaluation_job.idempotency_key,
                            "command_id": evaluation_job.command_id,
                            "command_fingerprint": evaluation_job.command_fingerprint,
                            "expected_snapshot_version": evaluation_job.expected_snapshot_version,
                            "command_payload": json.dumps(evaluation_job.command_payload),
                            "status": evaluation_job.status,
                            "error_message": evaluation_job.error_message,
                        },
                    )
                    if evaluation_job_status is not None:
                        cursor.execute(
                            f"""
                            UPDATE {self._schema}.evaluation_job
                            SET status = %(status)s,
                                error_message = %(error_message)s,
                                updated_at = now(),
                                completed_at = CASE
                                    WHEN %(status)s IN ('succeeded', 'failed') THEN now()
                                    ELSE completed_at
                                END
                            WHERE job_id = %(job_id)s
                            """,
                            {
                                "job_id": evaluation_job.job_id,
                                "status": evaluation_job_status,
                                "error_message": evaluation_job_error,
                            },
                        )
                cursor.execute(
                    f"""
                    INSERT INTO {self._schema}.idempotency_key
                        (learner_id, command_id, response_hash, response_payload)
                    VALUES (%(learner_id)s, %(command_id)s, %(response_hash)s, %(response_payload)s)
                    ON CONFLICT (learner_id, command_id) DO UPDATE SET
                        response_hash = excluded.response_hash,
                        response_payload = excluded.response_payload
                    """,
                    {
                        "learner_id": session_id,
                        "command_id": key,
                        "response_hash": fingerprint,
                        "response_payload": json.dumps(_command_response(payload, command_id)),
                    },
                )
        return saved

    def _insert_vector(self, cursor: Any, record: VectorEmbedding) -> None:
        if self._embedding_dimensions is None:
            raise AdapterValidationError("embedding dimensions are required for CockroachDB vector writes")
        embedding = validate_vector(record.embedding, self._embedding_dimensions)
        if self._embedding_table is None:
            raise AdapterValidationError("embedding table is unavailable without dimensions")
        cursor.execute(
            build_embedding_insert_sql(
                self._embedding_dimensions,
                schema=self._schema,
                table=self._embedding_table,
            ),
            {
                "embedding_id": record.embedding_id,
                "learner_id": record.learner_id,
                "concept_id": record.concept_id,
                "source_event_id": record.source_event_id,
                "gap_id": record.gap_id,
                "memory_status": record.memory_status,
                "searchable": record.searchable,
                "consented": record.consented,
                "embedding": vector_literal(embedding, self._embedding_dimensions),
                "embedding_model": record.embedding_model,
                "embedding_dimensions": self._embedding_dimensions,
                "distance_metric": "cosine",
            },
        )

    def _tombstone_vector(
        self,
        cursor: Any,
        embedding_id: str,
        *,
        replacement_embedding_id: str | None = None,
        reason: str = "command",
    ) -> None:
        if self._embedding_table is None:
            raise AdapterValidationError(
                "embedding dimensions are required for CockroachDB vector tombstones"
            )
        cursor.execute(
            build_memory_tombstone_insert_sql(
                schema=self._schema,
                table=self._embedding_table,
            ),
            {
                "tombstone_id": embedding_id,
                "embedding_id": embedding_id,
                "replacement_embedding_id": replacement_embedding_id,
                "reason": reason,
            },
        )
        cursor.execute(
            build_embedding_tombstone_sql(
                schema=self._schema,
                table=self._embedding_table,
            ),
            {"embedding_id": embedding_id},
        )

    @staticmethod
    def _learning_event_id(snapshot: Snapshot) -> str:
        return storage_id(
            snapshot.learner_id,
            "event",
            f"{snapshot.session_id}:{snapshot.snapshot_version}",
        )

    def _persist_learning_event(
        self,
        cursor: Any,
        snapshot: Snapshot,
        *,
        event_id: str,
        idempotency_key: str,
        command_id: str,
        command_type: str,
        input_hash: str | None,
        command_payload: dict[str, object],
    ) -> None:
        payload = model_payload(snapshot)
        source_event_ids = [snapshot.attempt.event_id] if snapshot.attempt else []
        event_payload = {"command": command_payload, "snapshot": payload}
        cursor.execute(
            f"""
            INSERT INTO {self._schema}.learning_event
                (event_id, learner_id, session_id, idempotency_key, command_id,
                 command_type, snapshot_version, source_event_ids, input_hash,
                 output_hash, payload)
            VALUES (%(event_id)s, %(learner_id)s, %(session_id)s, %(idempotency_key)s,
                    %(command_id)s, %(command_type)s, %(snapshot_version)s,
                    %(source_event_ids)s, %(input_hash)s, %(output_hash)s,
                    CAST(%(payload)s AS JSONB))
            ON CONFLICT (event_id) DO NOTHING
            """,
            {
                "event_id": event_id,
                "learner_id": snapshot.learner_id,
                "session_id": snapshot.session_id,
                "idempotency_key": idempotency_key,
                "command_id": command_id,
                "command_type": command_type,
                "snapshot_version": snapshot.snapshot_version,
                "source_event_ids": source_event_ids,
                "input_hash": input_hash,
                "output_hash": response_hash(snapshot),
                "payload": json.dumps(event_payload),
            },
        )

    def command_result(self, session_id: str, key: str, fingerprint: str, command_id: str) -> Snapshot | None:
        # The migration uses learner_id as the idempotency partition. Session
        # IDs are the server-side learner partition for this demo deployment;
        # the normalized learner id remains in the snapshot payload.
        del command_id
        with self._connection_factory.connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"""
                    SELECT response_hash, response_payload
                    FROM {self._schema}.idempotency_key
                    WHERE learner_id = %(learner_id)s AND command_id = %(command_id)s
                    """,
                    {"learner_id": session_id, "command_id": key},
                )
                row = cursor.fetchone()
        if row is None:
            return None
        if str(row[0]) != fingerprint:
            raise IdempotencyConflict("Idempotency key was already used for another command.")
        return Snapshot.model_validate(_snapshot_from_command_response(_json_value(row[1])))

    def command_id(self, session_id: str, key: str) -> str | None:
        with self._connection_factory.connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"SELECT command_id, response_payload FROM {self._schema}.idempotency_key WHERE learner_id = %(learner_id)s AND command_id = %(command_id)s",
                    {"learner_id": session_id, "command_id": key},
                )
                row = cursor.fetchone()
        if row is None:
            return None
        response = _json_value(row[1])
        if isinstance(response, dict) and isinstance(response.get("commandId"), str):
            return response["commandId"]
        return str(row[0])

    def store_command(self, session_id: str, key: str, fingerprint: str, command_id: str, snapshot: Snapshot) -> None:
        payload = model_payload(snapshot)
        with self._connection_factory.connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"""
                    INSERT INTO {self._schema}.idempotency_key
                        (learner_id, command_id, response_hash, response_payload)
                    VALUES (%(learner_id)s, %(command_id)s, %(response_hash)s, %(response_payload)s)
                    ON CONFLICT (learner_id, command_id) DO NOTHING
                    """,
                    {
                        "learner_id": session_id,
                        "command_id": key,
                        "response_hash": fingerprint,
                        "response_payload": json.dumps(_command_response(payload, command_id)),
                    },
                )

    def _persist_normalized(
        self,
        cursor: Any,
        snapshot: Snapshot,
        *,
        learning_event_id: str | None = None,
    ) -> None:
        """Project the validated snapshot into queryable relational records.

        The JSON snapshot remains the transport projection. These additive rows
        are the durable query surface for retrieval, audits, and future MCP
        tools. Provider-only IDs are learner-scoped so deterministic fixture IDs
        cannot collide across learners.
        """

        learner_id = snapshot.learner_id
        concept_id = snapshot.concept.concept_id
        display_name = snapshot.learner_profile.display_name if snapshot.learner_profile else None
        cursor.execute(
            f"""
            INSERT INTO {self._schema}.learner (learner_id, display_name, consent_status)
            VALUES (%(learner_id)s, %(display_name)s, 'allowed')
            ON CONFLICT (learner_id) DO UPDATE SET
                display_name = COALESCE(excluded.display_name, {self._schema}.learner.display_name)
            """,
            {"learner_id": learner_id, "display_name": display_name},
        )
        cursor.execute(
            f"""
            INSERT INTO {self._schema}.concept (concept_id, concept_family, rubric_version)
            VALUES (%(concept_id)s, %(concept_family)s, %(rubric_version)s)
            ON CONFLICT (concept_id) DO UPDATE SET
                concept_family = excluded.concept_family,
                rubric_version = excluded.rubric_version
            """,
            {
                "concept_id": concept_id,
                "concept_family": snapshot.concept.family,
                "rubric_version": snapshot.concept.rubric_version,
            },
        )

        learning_goal = snapshot.learning_goal
        learning_map = snapshot.learning_map
        goal_id = storage_id(learner_id, "goal", learning_map.map_id)
        if learning_goal is not None:
            cursor.execute(
                f"""
                INSERT INTO {self._schema}.learning_goal
                    (goal_id, learner_id, topic, desired_outcome, audience, background)
                VALUES (%(goal_id)s, %(learner_id)s, %(topic)s, %(desired_outcome)s, %(audience)s, %(background)s)
                ON CONFLICT (goal_id) DO UPDATE SET
                    topic = excluded.topic,
                    desired_outcome = excluded.desired_outcome,
                    audience = excluded.audience,
                    background = excluded.background
                """,
                {
                    "goal_id": goal_id,
                    "learner_id": learner_id,
                    "topic": learning_goal.topic,
                    "desired_outcome": learning_goal.outcome,
                    "audience": learning_goal.audience,
                    "background": learning_goal.background or None,
                },
            )

        if learning_map.status != "none" and learning_goal is not None:
            map_id = storage_id(learner_id, "map", learning_map.map_id)
            cursor.execute(
                f"""
                INSERT INTO {self._schema}.learning_map_revision
                    (map_id, revision, goal_id, status, proposal_id, metadata)
                VALUES (%(map_id)s, %(revision)s, %(goal_id)s, %(status)s, %(proposal_id)s, CAST(%(metadata)s AS JSONB))
                ON CONFLICT (map_id, revision) DO UPDATE SET
                    status = excluded.status,
                    proposal_id = excluded.proposal_id,
                    metadata = excluded.metadata
                """,
                {
                    "map_id": map_id,
                    "revision": learning_map.revision,
                    "goal_id": goal_id,
                    "status": learning_map.status,
                    "proposal_id": learning_map.metadata.proposal_id,
                    "metadata": json.dumps(model_payload(learning_map.metadata)),
                },
            )
            node_ids = {
                node.id: storage_id(
                    learner_id,
                    "node",
                    f"{learning_map.map_id}:{learning_map.revision}:{node.id}",
                )
                for node in learning_map.nodes
            }
            for node in learning_map.nodes:
                cursor.execute(
                    f"""
                    INSERT INTO {self._schema}.learning_map_node
                        (node_id, map_id, revision, kind, label, detail, status, source)
                    VALUES (%(node_id)s, %(map_id)s, %(revision)s, %(kind)s, %(label)s, %(detail)s, %(status)s, %(source)s)
                    ON CONFLICT (node_id) DO UPDATE SET
                        label = excluded.label,
                        detail = excluded.detail,
                        status = excluded.status,
                        source = excluded.source
                    """,
                    {
                        "node_id": node_ids[node.id],
                        "map_id": map_id,
                        "revision": learning_map.revision,
                        "kind": node.kind,
                        "label": node.label,
                        "detail": node.detail,
                        "status": node.status,
                        "source": node.source,
                    },
                )
            for edge in learning_map.edges:
                cursor.execute(
                    f"""
                    INSERT INTO {self._schema}.learning_map_relationship
                        (relationship_id, map_id, revision, from_node_id, to_node_id, relationship_type, status)
                    VALUES (%(relationship_id)s, %(map_id)s, %(revision)s, %(from_node_id)s, %(to_node_id)s, %(relationship_type)s, %(status)s)
                    ON CONFLICT (relationship_id) DO UPDATE SET
                        relationship_type = excluded.relationship_type,
                        status = excluded.status
                    """,
                    {
                        "relationship_id": storage_id(
                            learner_id,
                            "relationship",
                            f"{learning_map.map_id}:{learning_map.revision}:{edge.id}",
                        ),
                        "map_id": map_id,
                        "revision": learning_map.revision,
                        "from_node_id": node_ids[edge.from_],
                        "to_node_id": node_ids[edge.to],
                        "relationship_type": edge.relation,
                        "status": edge.status,
                    },
                )

        attempt = snapshot.attempt
        if attempt is not None:
            attempt_id = storage_id(learner_id, "attempt", attempt.event_id)
            cursor.execute(
                f"""
                INSERT INTO {self._schema}.teach_back_attempt
                    (attempt_id, learner_id, concept_id, mission_id, response_text, confidence, prompt_version, rubric_result)
                VALUES (%(attempt_id)s, %(learner_id)s, %(concept_id)s, %(mission_id)s, %(response_text)s, %(confidence)s, %(prompt_version)s, CAST(%(rubric_result)s AS JSONB))
                ON CONFLICT (attempt_id) DO UPDATE SET
                    response_text = excluded.response_text,
                    confidence = excluded.confidence,
                    rubric_result = excluded.rubric_result
                """,
                {
                    "attempt_id": attempt_id,
                    "learner_id": learner_id,
                    "concept_id": attempt.concept_id,
                    "mission_id": attempt.mission_id,
                    "response_text": attempt.response_text,
                    "confidence": attempt.confidence,
                    "prompt_version": attempt.prompt_version,
                    "rubric_result": json.dumps(
                        {
                            "observations": attempt.observations,
                            "evidence": [model_payload(item) for item in attempt.evidence],
                            "gapProposals": [model_payload(item) for item in attempt.gap_proposals],
                            "selectedCandidateId": (
                                snapshot.evaluation_proposal.selected_candidate_id
                                if snapshot.evaluation_proposal is not None
                                else None
                            ),
                        }
                    ),
                },
            )
            evaluation = snapshot.evaluation_proposal
            if evaluation is not None:
                cursor.execute(
                    f"""
                    INSERT INTO {self._schema}.evaluation_proposal
                        (proposal_id, attempt_id, approval_status, payload, agent_version, rubric_version)
                    VALUES (%(proposal_id)s, %(attempt_id)s, %(approval_status)s, CAST(%(payload)s AS JSONB), %(agent_version)s, %(rubric_version)s)
                    ON CONFLICT (proposal_id) DO UPDATE SET
                        approval_status = excluded.approval_status,
                        payload = excluded.payload
                    """,
                    {
                        "proposal_id": storage_id(learner_id, "evaluation", evaluation.metadata.proposal_id),
                        "attempt_id": attempt_id,
                        "approval_status": evaluation.metadata.approval_state,
                        "payload": json.dumps(model_payload(evaluation)),
                        "agent_version": evaluation.metadata.agent_version,
                        "rubric_version": evaluation.metadata.rubric_version,
                    },
                )
            gap = snapshot.active_gap
            if gap is not None:
                gap_id = storage_id(learner_id, "gap", gap.gap_id)
                cursor.execute(
                    f"""
                    INSERT INTO {self._schema}.learning_gap
                        (gap_id, learner_id, concept_id, source_attempt_id, gap_type, gap_text, confidence, gap_status, corrected_value, searchable, tombstoned_at)
                    VALUES (%(gap_id)s, %(learner_id)s, %(concept_id)s, %(source_attempt_id)s, %(gap_type)s, %(gap_text)s, %(confidence)s, %(gap_status)s, %(corrected_value)s, %(searchable)s, CASE WHEN %(gap_status)s = 'FORGOTTEN' THEN now() ELSE NULL END)
                    ON CONFLICT (gap_id) DO UPDATE SET
                        gap_status = excluded.gap_status,
                        corrected_value = excluded.corrected_value,
                        searchable = excluded.searchable,
                        tombstoned_at = CASE WHEN excluded.gap_status = 'FORGOTTEN' THEN now() ELSE {self._schema}.learning_gap.tombstoned_at END
                    """,
                    {
                        "gap_id": gap_id,
                        "learner_id": learner_id,
                        "concept_id": snapshot.concept.concept_id,
                        "source_attempt_id": attempt_id,
                        "gap_type": gap.type,
                        "gap_text": gap.plain_language,
                        "confidence": gap.confidence,
                        "gap_status": gap.status,
                        "corrected_value": gap.corrected_value,
                        "searchable": gap.searchable,
                    },
                )
                intervention = snapshot.intervention
                cursor.execute(
                    f"""
                    INSERT INTO {self._schema}.intervention
                        (intervention_id, gap_id, intervention_type, prompt_payload, outcome)
                    VALUES (%(intervention_id)s, %(gap_id)s, %(intervention_type)s, CAST(%(prompt_payload)s AS JSONB), %(outcome)s)
                    ON CONFLICT (intervention_id) DO UPDATE SET
                        prompt_payload = excluded.prompt_payload,
                        outcome = excluded.outcome
                    """,
                    {
                        "intervention_id": storage_id(learner_id, "intervention", intervention.intervention_id),
                        "gap_id": gap_id,
                        "intervention_type": intervention.type,
                        "prompt_payload": json.dumps(model_payload(intervention)),
                        "outcome": intervention.outcome,
                    },
                )

        cursor.execute(
            f"""
            INSERT INTO {self._schema}.mission_projection
                (learner_id, concept_id, projection_version, mission_payload, source_event_id)
            VALUES (%(learner_id)s, %(concept_id)s, %(projection_version)s, CAST(%(mission_payload)s AS JSONB), %(source_event_id)s)
            ON CONFLICT (learner_id, concept_id) DO UPDATE SET
                projection_version = excluded.projection_version,
                mission_payload = excluded.mission_payload,
                source_event_id = excluded.source_event_id,
                updated_at = now()
            """,
            {
                "learner_id": learner_id,
                "concept_id": concept_id,
                "projection_version": snapshot.snapshot_version,
                "mission_payload": json.dumps(model_payload(snapshot.current_mission)),
                "source_event_id": snapshot.current_mission.source_event_id or snapshot.session_id,
            },
        )

        if snapshot.passport is not None:
            manifest = snapshot.passport.manifest
            cursor.execute(
                f"""
                INSERT INTO {self._schema}.artifact_manifest
                    (artifact_id, learner_id, source_event_ids, object_key, object_version_id, checksum_sha256, artifact_status, storage_provider, failure_message)
                VALUES (%(artifact_id)s, %(learner_id)s, %(source_event_ids)s, %(object_key)s, %(object_version_id)s, %(checksum_sha256)s, %(artifact_status)s, %(storage_provider)s, %(failure_message)s)
                ON CONFLICT (artifact_id) DO UPDATE SET
                    object_version_id = excluded.object_version_id,
                    checksum_sha256 = excluded.checksum_sha256,
                    artifact_status = excluded.artifact_status,
                    storage_provider = excluded.storage_provider,
                    failure_message = excluded.failure_message
                """,
                {
                    "artifact_id": storage_id(learner_id, "artifact", manifest.artifact_id),
                    "learner_id": learner_id,
                    "source_event_ids": manifest.source_event_ids,
                    "object_key": manifest.s3_key,
                    "object_version_id": manifest.version_id,
                    "checksum_sha256": manifest.checksum,
                    "artifact_status": manifest.status.upper(),
                    "storage_provider": manifest.storage_label,
                    "failure_message": manifest.failure_message,
                },
            )

        audit_id = storage_id(learner_id, "audit", f"{snapshot.session_id}:{snapshot.snapshot_version}")
        source_event_ids = ([learning_event_id] if learning_event_id else []) + (
            [snapshot.attempt.event_id] if snapshot.attempt else []
        )
        cursor.execute(
            f"""
            INSERT INTO {self._schema}.audit_event
                (event_id, learner_id, session_id, actor, action, provider, source_event_ids, output_hash, payload)
            VALUES (%(event_id)s, %(learner_id)s, %(session_id)s, 'orion-service', %(action)s, %(provider)s, %(source_event_ids)s, %(output_hash)s, CAST(%(payload)s AS JSONB))
            ON CONFLICT (event_id) DO NOTHING
            """,
            {
                "event_id": audit_id,
                "learner_id": learner_id,
                "session_id": snapshot.session_id,
                "action": snapshot.operation.label,
                "provider": "mock" if snapshot.agent_mode == "mock" else "live",
                "source_event_ids": source_event_ids,
                "output_hash": response_hash(snapshot),
                "payload": json.dumps({"snapshotVersion": snapshot.snapshot_version}),
            },
        )

    def find_passport(self, passport_id: str, *, session_id: str | None = None) -> Passport | None:
        with self._connection_factory.connection() as connection:
            with connection.cursor() as cursor:
                if session_id is None:
                    cursor.execute(f"SELECT snapshot_payload FROM {self._schema}.session_snapshot")
                else:
                    cursor.execute(
                        f"SELECT snapshot_payload FROM {self._schema}.session_snapshot WHERE session_id = %(session_id)s",
                        {"session_id": session_id},
                    )
                rows = cursor.fetchall()
        for row in rows:
            snapshot = Snapshot.model_validate(_json_value(row[0]))
            passport = snapshot.passport
            if passport and passport.manifest.artifact_id == passport_id:
                return passport
        return None


def _json_value(value: Any) -> Any:
    if isinstance(value, (dict, list)):
        return value
    if isinstance(value, str):
        return json.loads(value)
    raise AdapterValidationError("CockroachDB returned an invalid JSON projection")


def _evaluation_job_from_row(row: tuple[Any, ...]) -> EvaluationJob:
    payload = _json_value(row[7])
    if not isinstance(payload, dict):
        raise AdapterValidationError("CockroachDB returned an invalid evaluation job payload")
    return EvaluationJob(
        job_id=str(row[0]),
        session_id=str(row[1]),
        learner_id=str(row[2]),
        idempotency_key=str(row[3]),
        command_id=str(row[4]),
        command_fingerprint=str(row[5]),
        expected_snapshot_version=int(row[6]),
        command_payload=payload,
        status=str(row[8]),  # type: ignore[arg-type]
        error_message=str(row[9]) if row[9] is not None else None,
        updated_at=row[10],
    )


def response_hash(snapshot: Snapshot) -> str:
    """Stable hash helper for audit/integration tests; never logs payload text."""

    encoded = json.dumps(model_payload(snapshot), sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(encoded).hexdigest()


def _command_response(payload: dict[str, Any], command_id: str) -> dict[str, Any]:
    """Keep the original client command ID without changing the public snapshot."""

    return {"snapshot": payload, "commandId": command_id}


def _snapshot_from_command_response(value: Any) -> Any:
    """Read both wrapped new rows and legacy snapshot-only idempotency rows."""

    if isinstance(value, dict) and isinstance(value.get("snapshot"), dict):
        return value["snapshot"]
    return value
