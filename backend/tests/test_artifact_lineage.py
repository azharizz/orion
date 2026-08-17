from __future__ import annotations

from dataclasses import dataclass, field

import pytest

from orion_backend.application.service import BackendUnavailable, OrionService
from orion_backend.config import Settings
from orion_backend.contracts.commands import (
    ApproveLearningMapPayload,
    SelectHypothesisPayload,
    SubmitAttemptPayload,
)
from orion_backend.contracts.models import GapRecord, LearningGoalInput, Snapshot
from orion_backend.ports import StoredObject


@dataclass
class RecordingObjectStore:
    writes: list[tuple[str, bytes]] = field(default_factory=list)
    ensure_bucket_calls: int = 0

    def ensure_bucket(self) -> None:
        self.ensure_bucket_calls += 1

    def put_artifact(
        self,
        key: str,
        body: bytes,
        *,
        content_type: str = "application/octet-stream",
        metadata: dict[str, str] | None = None,
    ) -> StoredObject:
        self.writes.append((key, body))
        version_number = len(self.writes)
        return StoredObject(
            key=key,
            version_id=f"s3-version-{version_number}",
            checksum_sha256=f"s3-checksum-{version_number}",
            content_type=content_type,
            size_bytes=len(body),
            metadata=dict(metadata or {}),
        )


@dataclass
class FailingObjectStore:
    ensure_bucket_calls: int = 0

    def ensure_bucket(self) -> None:
        self.ensure_bucket_calls += 1

    def put_artifact(self, *_args: object, **_kwargs: object) -> StoredObject:
        raise RuntimeError("S3 unavailable")


def _confirmed_snapshot() -> tuple[Snapshot, GapRecord]:
    service = OrionService(settings=Settings(enable_mock_data=True))
    initial = service.get_snapshot("artifact-lineage-session")
    proposed = service._propose_map(
        initial,
        LearningGoalInput(
            display_name="Test learner",
            topic="Correlation and causation",
            outcome="explain why correlation is not proof",
            audience="a new learner",
        ),
    )
    assert proposed.map_proposal is not None
    approved = service._approve_map(
        proposed,
        ApproveLearningMapPayload(
            proposal_id=proposed.map_proposal.proposal_id,
            nodes=proposed.map_proposal.map.nodes,
        ),
    )
    attempted = service._submit_attempt(
        approved,
        SubmitAttemptPayload(
            response_text=(
                "Correlation does not prove causation. A third variable could influence both "
                "events, so I would inspect evidence before deciding."
            ),
            confidence=3,
        ),
    )
    assert attempted.attempt is not None
    assert attempted.active_gap is None
    candidate = attempted.evaluation_proposal.gap_proposals[0]  # type: ignore[union-attr]
    selected = service._select_hypothesis(
        attempted,
        SelectHypothesisPayload(candidate_id=candidate.candidate_id),
    )
    assert selected.active_gap is not None
    return selected, selected.active_gap


def test_live_passport_reuses_key_and_preserves_each_returned_s3_lineage() -> None:
    snapshot, gap = _confirmed_snapshot()
    store = RecordingObjectStore()
    service = OrionService(
        settings=Settings(enable_mock_data=False),
        repository=object(),
        object_store=store,
        object_store_provider="s3",
    )

    first = service._passport(snapshot, gap)
    second = service._passport(
        snapshot,
        gap.model_copy(update={"corrected_value": "Inspect a hidden variable before claiming causation."}),
    )

    expected_key = f"passports/{snapshot.learner_id}/{snapshot.attempt.event_id}.json"  # type: ignore[union-attr]
    assert [key for key, _body in store.writes] == [expected_key, expected_key]
    assert first.manifest.s3_key == second.manifest.s3_key == expected_key
    assert first.manifest.artifact_id == second.manifest.artifact_id
    assert first.manifest.version_id == "s3-version-1"
    assert first.manifest.checksum == "s3-checksum-1"
    assert second.manifest.version_id == "s3-version-2"
    assert second.manifest.checksum == "s3-checksum-2"
    assert first.manifest.version_id != second.manifest.version_id
    assert first.manifest.checksum != second.manifest.checksum
    assert store.ensure_bucket_calls == 2


def test_live_passport_failure_clears_uncommitted_lineage() -> None:
    snapshot, gap = _confirmed_snapshot()
    store = FailingObjectStore()
    service = OrionService(
        settings=Settings(enable_mock_data=False),
        repository=object(),
        object_store=store,
        object_store_provider="s3",
    )

    failed = service._passport(snapshot, gap)

    assert failed.manifest.status == "failed"
    assert failed.manifest.s3_key == f"passports/{snapshot.learner_id}/{snapshot.attempt.event_id}.json"  # type: ignore[union-attr]
    assert failed.manifest.version_id == ""
    assert failed.manifest.checksum == ""
    assert failed.manifest.storage_label == "S3 artifact layer"
    assert failed.manifest.failure_message == "Object store upload failed"
    assert store.ensure_bucket_calls == 1


def test_live_passport_rejects_provider_response_without_version_or_checksum() -> None:
    snapshot, gap = _confirmed_snapshot()

    class IncompleteObjectStore(RecordingObjectStore):
        def put_artifact(
            self,
            key: str,
            body: bytes,
            *,
            content_type: str = "application/octet-stream",
            metadata: dict[str, str] | None = None,
        ) -> StoredObject:
            self.writes.append((key, body))
            return StoredObject(
                key=key,
                version_id="null",
                checksum_sha256="",
                content_type=content_type,
                size_bytes=len(body),
                metadata=dict(metadata or {}),
            )

    service = OrionService(
        settings=Settings(enable_mock_data=False),
        repository=object(),
        object_store=IncompleteObjectStore(),
        object_store_provider="s3",
    )

    failed = service._passport(snapshot, gap)

    assert failed.manifest.status == "failed"
    assert failed.manifest.version_id == ""
    assert failed.manifest.checksum == ""
    assert failed.manifest.failure_message == "Object store upload failed"


def test_live_service_does_not_construct_an_in_memory_repository() -> None:
    with pytest.raises(BackendUnavailable, match="live repository is not configured"):
        OrionService(settings=Settings(enable_mock_data=False))
