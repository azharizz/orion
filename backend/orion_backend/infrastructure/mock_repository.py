from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from threading import RLock

from ..contracts.models import Passport, Snapshot
from ..contracts.reset import LearnerEraseResult
from ..errors import InfrastructureError, InfrastructureUnavailableError
from ..ports import EvaluationJob, VectorEmbedding


class SnapshotConflict(RuntimeError):
    def __init__(self, expected: int, actual: int) -> None:
        super().__init__(f"Snapshot version conflict: expected {expected}, current {actual}.")
        self.expected = expected
        self.actual = actual


class IdempotencyConflict(RuntimeError):
    """The same idempotency key was reused for a different command."""


@dataclass(frozen=True)
class StoredCommand:
    fingerprint: str
    command_id: str
    snapshot: Snapshot


class InMemorySnapshotRepository:
    """Thread-safe repository used only when ENABLE_MOCK_DATA is true."""

    def __init__(self) -> None:
        self._snapshots: dict[str, Snapshot] = {}
        self._commands: dict[tuple[str, str], StoredCommand] = {}
        self._evaluation_jobs: dict[str, EvaluationJob] = {}
        self._lock = RLock()

    def get(self, session_id: str) -> Snapshot | None:
        with self._lock:
            snapshot = self._snapshots.get(session_id)
            return snapshot.model_copy(deep=True) if snapshot else None

    def put_initial(self, snapshot: Snapshot) -> Snapshot:
        with self._lock:
            existing = self._snapshots.get(snapshot.session_id)
            if existing:
                return existing.model_copy(deep=True)
            self._snapshots[snapshot.session_id] = snapshot.model_copy(deep=True)
            return snapshot.model_copy(deep=True)

    def save(self, snapshot: Snapshot, expected_version: int) -> Snapshot:
        with self._lock:
            current = self._snapshots.get(snapshot.session_id)
            actual = current.snapshot_version if current else 0
            if actual != expected_version:
                raise SnapshotConflict(expected_version, actual)
            saved = snapshot.model_copy(update={"snapshot_version": actual + 1}, deep=True)
            self._snapshots[snapshot.session_id] = saved
            return saved.model_copy(deep=True)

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
        """Commit the snapshot and idempotency record under one repository lock."""

        del (
            vector_record,
            vector_tombstone_id,
            vector_tombstone_reason,
            command_type,
            command_payload,
            event_idempotency_key,
            event_command_id,
        )
        with self._lock:
            current = self._snapshots.get(session_id)
            actual = current.snapshot_version if current else 0
            if actual != expected_version:
                raise SnapshotConflict(expected_version, actual)
            saved = snapshot.model_copy(update={"snapshot_version": actual + 1}, deep=True)
            self._snapshots[session_id] = saved
            if evaluation_job is not None:
                self._evaluation_jobs.setdefault(evaluation_job.job_id, evaluation_job)
            if evaluation_job_status is not None and evaluation_job is not None:
                current_job = self._evaluation_jobs.get(evaluation_job.job_id, evaluation_job)
                self._evaluation_jobs[evaluation_job.job_id] = replace(
                    current_job,
                    status=evaluation_job_status,  # type: ignore[arg-type]
                    error_message=evaluation_job_error,
                    updated_at=datetime.now(UTC),
                )
            self._commands[(session_id, key)] = StoredCommand(fingerprint, command_id, saved)
            return saved.model_copy(deep=True)

    def get_evaluation_job(self, job_id: str) -> EvaluationJob | None:
        with self._lock:
            return self._evaluation_jobs.get(job_id)

    def claim_evaluation_job(self, job_id: str) -> EvaluationJob | None:
        with self._lock:
            job = self._evaluation_jobs.get(job_id)
            if job is None:
                return None
            if job.status != "queued":
                return None
            claimed = replace(job, status="running", updated_at=datetime.now(UTC))
            self._evaluation_jobs[job_id] = claimed
            return claimed

    def delete_evaluation_job(self, job_id: str) -> None:
        with self._lock:
            self._evaluation_jobs.pop(job_id, None)

    def command_result(self, session_id: str, key: str, fingerprint: str, command_id: str) -> Snapshot | None:
        with self._lock:
            stored = self._commands.get((session_id, key))
            if not stored:
                return None
            if stored.fingerprint != fingerprint:
                raise IdempotencyConflict("Idempotency key was already used for another command.")
            # A retry with the same client command id is always safe to replay.
            # A different command id with an explicit stale version must still
            # pass optimistic concurrency checks in the application service.
            return stored.snapshot.model_copy(deep=True)

    def command_id(self, session_id: str, key: str) -> str | None:
        with self._lock:
            stored = self._commands.get((session_id, key))
            return stored.command_id if stored else None

    def store_command(self, session_id: str, key: str, fingerprint: str, command_id: str, snapshot: Snapshot) -> None:
        with self._lock:
            self._commands[(session_id, key)] = StoredCommand(fingerprint, command_id, snapshot.model_copy(deep=True))

    def find_passport(self, passport_id: str, *, session_id: str | None = None) -> Passport | None:
        with self._lock:
            snapshots = [self._snapshots[session_id]] if session_id in self._snapshots else self._snapshots.values()
            for snapshot in snapshots:
                if snapshot.passport and snapshot.passport.manifest.artifact_id == passport_id:
                    return snapshot.passport.model_copy(deep=True)
        return None

    def erase_session(self, session_id: str, *, object_store: object | None = None) -> LearnerEraseResult:
        """Erase local state with the same idempotent result as live reset."""

        with self._lock:
            snapshot = self._snapshots.get(session_id)
            artifact = snapshot.passport.manifest if snapshot and snapshot.passport else None
            should_delete_artifact = bool(
                artifact
                and artifact.status == "created"
                and artifact.storage_label != "S3 artifact layer (simulated)"
                and artifact.s3_key
                and artifact.version_id
                and artifact.version_id != "null"
            )
            if should_delete_artifact:
                delete_artifact = getattr(object_store, "delete_artifact", None)
                if not callable(delete_artifact):
                    raise InfrastructureUnavailableError(
                        "object store is required to erase the learner artifact"
                    )
                try:
                    delete_artifact(artifact.s3_key, version_id=artifact.version_id)
                except InfrastructureError:
                    raise
                except Exception as error:
                    raise InfrastructureUnavailableError(
                        "versioned artifact deletion failed; learner data was not erased"
                    ) from error

            self._snapshots.pop(session_id, None)
            self._commands = {
                key: value for key, value in self._commands.items() if key[0] != session_id
            }
            self._evaluation_jobs = {
                job_id: job
                for job_id, job in self._evaluation_jobs.items()
                if job.session_id != session_id
            }
            return LearnerEraseResult(deleted_artifact_count=1 if should_delete_artifact else 0)


def command_fingerprint(command_type: str, payload: dict[str, object]) -> str:
    encoded = json.dumps({"type": command_type, "payload": payload}, sort_keys=True, separators=(",", ":"), default=str).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()
