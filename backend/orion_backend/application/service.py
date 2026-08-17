from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
from datetime import UTC, datetime
from typing import Any, TypeVar

from pydantic import BaseModel, ValidationError

from ..agent.mock_agent import MockLearningAgent
from ..agent.policy import PolicyViolation, validate_evaluation, validate_learning_map
from ..agent.ports import LearningAgentContext, LearningAgentPort
from ..agent.scoring import build_gap_candidates, score_teach_back
from ..config import Settings
from ..contracts.commands import (
    ApproveLearningMapPayload,
    CommandRequest,
    DecideGapPayload,
    EmptyPayload,
    ProposalIdPayload,
    ReasonPayload,
    SelectHypothesisPayload,
    SelectQuestPayload,
    SubmitAttemptPayload,
)
from ..contracts.models import (
    ArtifactManifest,
    Attempt,
    CounterfactualResult,
    EvaluationProposal,
    GapRecord,
    LearnerProfile,
    LearningGoalInput,
    MemoryTrace,
    OperationStatus,
    Passport,
    RuntimeStatus,
    Snapshot,
    model_payload,
)
from ..contracts.reset import LearnerEraseResult
from ..domain.fixtures import (
    MOCK_TIME,
    ONBOARDING_CONCEPT,
    ONBOARDING_MISSION,
    REPAIRED_MISSION,
    adapted_mission_for_goal,
    artifact_checksum,
    blank_trace,
    compact_text,
    concept_for_goal,
    empty_learning_map,
    empty_learning_map_for_goal,
    event_log,
    intervention_for,
    mode_info,
    repaired_mission_for_goal,
    retrieval_trace,
)
from ..errors import InfrastructureError, InfrastructureUnavailableError
from ..infrastructure.identifiers import storage_id
from ..infrastructure.mock_repository import (
    InMemorySnapshotRepository,
    SnapshotConflict,
    command_fingerprint,
)
from ..ports import (
    EvaluationJob,
    McpRetrievalRequest,
    ObjectStore,
    VectorEmbedding,
    VectorMemoryStore,
    VectorSearchFilters,
)
from .practice_node_policy import (
    MAX_APPROVED_PRACTICE_NODES,
    approved_practice_node_count,
    bound_practice_proposals,
)

PayloadModel = TypeVar("PayloadModel", bound=BaseModel)
EVALUATION_POLL_AFTER_MS = 1_000
AGENT_JOB_TYPE_FIELD = "_orion_job_type"
LEARNING_MAP_JOB_TYPE = "propose-learning-map"
LEARNING_MAP_MAX_WORKER_LEASE_SECONDS = 60.0


class BackendUnavailable(RuntimeError):
    pass


class CommandPayloadError(ValueError):
    pass


def _recommendation_set_id(proposal: Any) -> str:
    """Group sibling practice proposals by the teach-back that produced them."""
    source_events = proposal.metadata.source_event_ids
    return source_events[0] if source_events else proposal.metadata.proposal_id


def _job_type(job: EvaluationJob) -> str:
    value = job.command_payload.get(AGENT_JOB_TYPE_FIELD)
    return value if isinstance(value, str) and value else "submit-attempt"


def _job_payload(job: EvaluationJob) -> dict[str, Any]:
    return {
        key: value
        for key, value in job.command_payload.items()
        if key != AGENT_JOB_TYPE_FIELD
    }


class OrionService:
    def __init__(
        self,
        settings: Settings,
        repository: Any | None = None,
        agent: LearningAgentPort | None = None,
        *,
        object_store: ObjectStore | None = None,
        vector_store: VectorMemoryStore | None = None,
        mcp_client: Any | None = None,
        live_error: str | None = None,
        object_store_provider: str = "mock",
    ) -> None:
        self.settings = settings
        if repository is None:
            if not settings.enable_mock_data:
                raise BackendUnavailable("live repository is not configured")
            repository = InMemorySnapshotRepository()
        self.repository = repository
        self.agent = agent or MockLearningAgent()
        self.object_store = object_store
        self.vector_store = vector_store
        self.mcp_client = mcp_client
        self.live_error = live_error
        self.object_store_provider = object_store_provider

    def runtime_status(self) -> RuntimeStatus:
        status = self.settings.runtime_status()
        if not self.settings.enable_mock_data and self.live_error:
            status["agent_mode"] = "unavailable"
        return RuntimeStatus(**status)

    def _require_runtime(self) -> None:
        if not self.settings.enable_mock_data and self.live_error:
            raise BackendUnavailable(self.live_error)

    def get_snapshot(self, session_id: str) -> Snapshot:
        self._require_runtime()
        existing = self.repository.get(session_id)
        if existing:
            return existing
        return self.repository.put_initial(self._initial_snapshot(session_id))

    def get_passport(self, passport_id: str, *, session_id: str | None = None) -> Passport | None:
        self._require_runtime()
        return self.repository.find_passport(passport_id, session_id=session_id)

    def erase_session(self, session_id: str) -> LearnerEraseResult:
        """Erase the signed session's learner partition through the repository boundary."""

        self._require_runtime()
        erase = getattr(self.repository, "erase_session", None)
        if not callable(erase):
            raise BackendUnavailable("live repository does not support learner reset")
        try:
            return erase(session_id, object_store=self.object_store)
        except InfrastructureError:
            raise
        except Exception as error:
            raise InfrastructureUnavailableError("learner reset failed") from error

    def execute(self, session_id: str, command: CommandRequest, idempotency_key: str | None = None) -> Snapshot:
        self._require_runtime()
        key = idempotency_key or command.command_id
        fingerprint = command_fingerprint(command.type, command.payload)
        cached = self.repository.command_result(session_id, key, fingerprint, command.command_id)
        if cached:
            # Idempotent retries with the original command id replay safely.
            # A new command id carrying an explicit old snapshot version is a
            # genuine optimistic-concurrency conflict, not a retry.
            if (
                command.expected_snapshot_version is not None
                and self.repository.command_id(session_id, key) != command.command_id
            ):
                current = self.get_snapshot(session_id)
                if command.expected_snapshot_version != current.snapshot_version:
                    raise SnapshotConflict(command.expected_snapshot_version, current.snapshot_version)
            return cached

        current = self.get_snapshot(session_id)
        if command.expected_snapshot_version is not None and command.expected_snapshot_version != current.snapshot_version:
            raise SnapshotConflict(command.expected_snapshot_version, current.snapshot_version)

        payload = self._payload(command)
        if not self.settings.enable_mock_data and command.type == "submit-attempt":
            if current.operation.state == "pending":
                # A second live submission must not create a second worker for
                # the same learner while the first evaluation is in flight.
                return self._error(
                    current,
                    "Evaluation is still running",
                    "Wait for the current teach-back evaluation to complete before submitting another attempt.",
                )
            return self._queue_evaluation(
                session_id,
                command,
                payload,  # type: ignore[arg-type]
                key,
                fingerprint,
                current,
            )
        if not self.settings.enable_mock_data and command.type == "propose-learning-map":
            if current.operation.state == "pending":
                return self._error(
                    current,
                    "Learning map is still generating",
                    "Wait for the current live map proposal to complete before starting another one.",
                )
            return self._queue_learning_map(
                session_id,
                command,
                payload,  # type: ignore[arg-type]
                key,
                fingerprint,
                current,
            )
        next_snapshot = self._apply(current, command.type, payload)
        vector_record: VectorEmbedding | None = None
        vector_tombstone_id: str | None = None
        vector_tombstone_reason = "command"
        if (
            not self.settings.enable_mock_data
            and command.type == "decide-gap"
            and next_snapshot.memory_state == "confirmed"
            and next_snapshot.active_gap is not None
        ):
            # Build the embedding before the transaction, but insert it only
            # after the normalized gap row has been projected. The repository
            # then commits the snapshot, gap, vector row, and idempotency
            # response together.
            vector_record = self._confirmed_memory_vector(next_snapshot, next_snapshot.active_gap)
        if (
            not self.settings.enable_mock_data
            and current.active_gap is not None
            and current.active_gap.searchable
            and (
                next_snapshot.active_gap is None
                or not next_snapshot.active_gap.searchable
                or (
                    vector_record is not None
                    and next_snapshot.active_gap.embedding_id != current.active_gap.embedding_id
                )
            )
        ):
            vector_tombstone_id = storage_id(
                current.learner_id,
                "embedding",
                current.active_gap.embedding_id,
            )
            vector_tombstone_reason = (
                "correction"
                if vector_record is not None
                and next_snapshot.active_gap is not None
                and next_snapshot.active_gap.searchable
                else command.type
            )
        save_and_store = getattr(self.repository, "save_and_store_command", None)
        try:
            if callable(save_and_store):
                saved = save_and_store(
                    session_id,
                    key,
                    fingerprint,
                    command.command_id,
                    next_snapshot,
                    current.snapshot_version,
                    vector_record=vector_record,
                    vector_tombstone_id=vector_tombstone_id,
                    vector_tombstone_reason=vector_tombstone_reason,
                    command_type=command.type,
                    command_payload=command.payload,
                )
            else:
                if vector_record is not None or vector_tombstone_id is not None:
                    raise BackendUnavailable("live repository does not support atomic vector writes")
                saved = self.repository.save(next_snapshot, expected_version=current.snapshot_version)
                self.repository.store_command(session_id, key, fingerprint, command.command_id, saved)
            return saved
        except Exception:
            self._cleanup_failed_artifact(next_snapshot)
            raise

    def _queue_evaluation(
        self,
        session_id: str,
        command: CommandRequest,
        payload: SubmitAttemptPayload,
        key: str,
        fingerprint: str,
        current: Snapshot,
    ) -> Snapshot:
        """Persist a pending evaluation without calling the model.

        The API route dispatches the returned job ID to an asynchronous Lambda
        invocation after this transaction commits. Keeping queue creation in
        the same transaction as the pending snapshot and idempotency record
        prevents a request timeout from losing the work envelope.
        """

        save_and_store = getattr(self.repository, "save_and_store_command", None)
        if not callable(save_and_store):
            raise BackendUnavailable("live repository does not support asynchronous evaluation jobs")
        job_id = storage_id(current.learner_id, "evaluation-job", command.command_id)
        normalized_payload = payload.model_dump(mode="json", by_alias=False)
        job = EvaluationJob(
            job_id=job_id,
            session_id=session_id,
            learner_id=current.learner_id,
            idempotency_key=key,
            command_id=command.command_id,
            command_fingerprint=fingerprint,
            expected_snapshot_version=current.snapshot_version,
            command_payload=normalized_payload,
        )
        pending = current.model_copy(
            update={
                "operation": OperationStatus(
                    state="pending",
                    label="Evaluating teach-back",
                    detail="Orion is evaluating your explanation. This panel will update automatically.",
                    recoverable=False,
                    job_id=job_id,
                    poll_after_ms=EVALUATION_POLL_AFTER_MS,
                )
            },
            deep=True,
        )
        return save_and_store(
            session_id,
            key,
            fingerprint,
            command.command_id,
            pending,
            current.snapshot_version,
            command_type="submit-attempt-queued",
            command_payload=command.payload,
            evaluation_job=job,
        )

    def _queue_learning_map(
        self,
        session_id: str,
        command: CommandRequest,
        payload: LearningGoalInput,
        key: str,
        fingerprint: str,
        current: Snapshot,
    ) -> Snapshot:
        """Queue the first live map so the browser never waits on API Gateway.

        Map generation uses the same real bounded agent as every other live
        operation, but the model provider can take longer than the HTTP API's
        thirty-second ceiling. The goal and a durable job are committed before
        the worker is invoked; the client then polls the existing evaluation
        endpoint for the completed proposal.
        """

        save_and_store = getattr(self.repository, "save_and_store_command", None)
        if not callable(save_and_store):
            raise BackendUnavailable("live repository does not support asynchronous map proposals")

        goal = payload.model_copy(
            update={
                "display_name": payload.display_name.strip(),
                "topic": payload.topic.strip(),
                "outcome": payload.outcome.strip(),
                "audience": payload.audience.strip(),
                "background": payload.background.strip(),
            }
        )
        if not goal.display_name or not goal.topic or not goal.outcome or not goal.audience:
            return self._error(
                current,
                "Complete your learner profile",
                "Your name, topic, outcome, and audience are required.",
            )

        job_id = storage_id(current.learner_id, "learning-map-job", command.command_id)
        job_payload = {
            AGENT_JOB_TYPE_FIELD: LEARNING_MAP_JOB_TYPE,
            **goal.model_dump(mode="json"),
        }
        job = EvaluationJob(
            job_id=job_id,
            session_id=session_id,
            learner_id=current.learner_id,
            idempotency_key=key,
            command_id=command.command_id,
            command_fingerprint=fingerprint,
            expected_snapshot_version=current.snapshot_version,
            command_payload=job_payload,
        )
        goal_concept = concept_for_goal(goal)
        empty_map = empty_learning_map_for_goal(goal, "live")
        pending = current.model_copy(
            update={
                "concept": goal_concept,
                "current_mission": empty_map.starter_mission,
                "default_mission": empty_map.starter_mission,
                "adapted_mission": adapted_mission_for_goal(goal, goal_concept.concept_id),
                "learner_profile": LearnerProfile(display_name=goal.display_name),
                "learning_goal": goal,
                "learning_map": empty_map,
                "map_proposal": None,
                "active_quest_id": None,
                "agent_mode": "live",
                "operation": OperationStatus(
                    state="pending",
                    label="Generating learning map",
                    detail="The live bounded agent is shaping your first map. This screen will update automatically.",
                    recoverable=False,
                    job_id=job_id,
                    poll_after_ms=EVALUATION_POLL_AFTER_MS,
                ),
            },
            deep=True,
        )
        return save_and_store(
            session_id,
            key,
            fingerprint,
            command.command_id,
            pending,
            current.snapshot_version,
            command_type="propose-learning-map-queued",
            command_payload=command.payload,
            evaluation_job=job,
        )

    def process_evaluation_job(self, job_id: str) -> Snapshot:
        """Run one durable live evaluation from the Lambda worker path."""

        claim = getattr(self.repository, "claim_evaluation_job", None)
        get_job = getattr(self.repository, "get_evaluation_job", None)
        if not callable(claim) or not callable(get_job):
            raise BackendUnavailable("live repository does not support asynchronous evaluation jobs")
        existing = get_job(job_id)
        if existing is None:
            raise BackendUnavailable("evaluation job was not found")
        current = self.get_snapshot(existing.session_id)
        if existing.status in {"succeeded", "failed"}:
            return current
        job = claim(job_id)
        if job is None:
            # Another Lambda delivery claimed the queued row first. It owns
            # the model call; this delivery must exit without evaluating twice.
            return current
        if job.status != "running":
            return current
        try:
            if _job_type(job) == LEARNING_MAP_JOB_TYPE:
                payload = LearningGoalInput.model_validate(_job_payload(job))
                evaluated = self._propose_map(current, payload)
            else:
                payload = SubmitAttemptPayload.model_validate(_job_payload(job))
                evaluated = self._submit_attempt(current, payload, allow_pending=True)
            return self._save_evaluation_result(job, current, evaluated, "succeeded")
        except Exception:
            # Provider failures are intentionally generic in the learner
            # projection. Detailed provider diagnostics stay in server logs,
            # while the job remains pollable and retryable by the learner.
            map_job = _job_type(job) == LEARNING_MAP_JOB_TYPE
            failed = self._error(
                current,
                "Learning map generation failed" if map_job else "Teach-back evaluation failed",
                "The live agent could not finish this map. You can safely try again."
                if map_job
                else "The AI evaluator could not finish this attempt. You can safely retry it.",
            )
            return self._save_evaluation_result(
                job,
                current,
                failed,
                "failed",
                error_message="live map provider failed" if map_job else "live evaluation provider failed",
            )

    def fail_evaluation_job(self, job_id: str) -> Snapshot:
        """Turn a queue-dispatch failure into a durable, pollable error."""

        get_job = getattr(self.repository, "get_evaluation_job", None)
        if not callable(get_job):
            raise BackendUnavailable("live repository does not support asynchronous evaluation jobs")
        job = get_job(job_id)
        if job is None:
            raise BackendUnavailable("evaluation job was not found")
        current = self.get_snapshot(job.session_id)
        if job.status in {"succeeded", "failed"} or current.operation.state != "pending":
            return current
        map_job = _job_type(job) == LEARNING_MAP_JOB_TYPE
        failed = self._error(
            current,
            "Learning map unavailable" if map_job else "Teach-back evaluation unavailable",
            "The live map worker could not be queued. You can safely try again."
            if map_job
            else "The AI evaluator could not be queued. You can safely retry this attempt.",
        )
        return self._save_evaluation_result(
            job,
            current,
            failed,
            "failed",
            error_message="map worker could not be queued" if map_job else "evaluation worker could not be queued",
        )

    def expire_stale_evaluation_job(self, job_id: str) -> Snapshot:
        """Convert an overlong worker lease into a retryable learner error.

        Lambda can be terminated before the worker gets a chance to persist its
        exception. Polling is therefore also a recovery boundary: once the
        durable job lease is older than the configured deadline, the learner
        must receive a terminal result instead of pending forever.
        """

        get_job = getattr(self.repository, "get_evaluation_job", None)
        if not callable(get_job):
            raise BackendUnavailable("live repository does not support asynchronous evaluation jobs")
        job = get_job(job_id)
        if job is None:
            raise BackendUnavailable("evaluation job was not found")
        current = self.get_snapshot(job.session_id)
        if job.status in {"succeeded", "failed"} or current.operation.state != "pending":
            return current
        updated_at = job.updated_at
        if updated_at.tzinfo is None:
            updated_at = updated_at.replace(tzinfo=UTC)
        age_seconds = (datetime.now(UTC) - updated_at).total_seconds()
        lease_seconds = self.settings.evaluation_job_timeout_seconds
        if _job_type(job) == LEARNING_MAP_JOB_TYPE:
            # Map generation is now off the HTTP path, but the worker still
            # shares Lambda's thirty-second ceiling. Do not turn a healthy
            # long-tail model response into a false timeout at the old
            # twenty-second teach-back lease.
            lease_seconds = max(lease_seconds, LEARNING_MAP_MAX_WORKER_LEASE_SECONDS)
        if age_seconds < lease_seconds:
            return current
        map_job = _job_type(job) == LEARNING_MAP_JOB_TYPE
        failed = self._error(
            current,
            "Learning map timed out" if map_job else "Teach-back evaluation timed out",
            "The live map took too long to finish. You can safely try again."
            if map_job
            else "The AI evaluator took too long to finish. You can safely retry this attempt.",
        )
        try:
            return self._save_evaluation_result(
                job,
                current,
                failed,
                "failed",
                error_message="map worker exceeded its temporary lease"
                if map_job
                else "evaluation worker exceeded its temporary lease",
            )
        except SnapshotConflict:
            # A worker may have completed at the same time as this poll. The
            # canonical snapshot wins over the timeout projection.
            return self.get_snapshot(job.session_id)

    def _save_evaluation_result(
        self,
        job: EvaluationJob,
        current: Snapshot,
        result: Snapshot,
        status: str,
        *,
        error_message: str | None = None,
    ) -> Snapshot:
        save_and_store = getattr(self.repository, "save_and_store_command", None)
        if not callable(save_and_store):
            raise BackendUnavailable("live repository does not support asynchronous evaluation jobs")
        command_type = _job_type(job)
        return save_and_store(
            job.session_id,
            job.idempotency_key,
            job.command_fingerprint,
            job.command_id,
            result,
            current.snapshot_version,
            command_type=command_type,
            command_payload=_job_payload(job),
            evaluation_job=job,
            evaluation_job_status=status,
            evaluation_job_error=error_message,
            # The queue transaction already owns the original command's
            # learning-event key. Completion is a second append-only event,
            # while the idempotency response still updates the original key
            # so a client retry receives the completed snapshot.
            event_idempotency_key=f"{job.idempotency_key}:evaluation",
            event_command_id=f"{job.command_id}:evaluation",
        )

    def counterfactual(self, session_id: str) -> CounterfactualResult:
        snapshot = self.get_snapshot(session_id)
        memory_available = snapshot.memory_state in {"confirmed", "repaired"} and bool(snapshot.active_gap and snapshot.active_gap.searchable)
        present = (
            repaired_mission_for_goal(snapshot.learning_goal, snapshot.concept.concept_id)
            if snapshot.memory_state == "repaired" and snapshot.learning_goal
            else REPAIRED_MISSION
            if snapshot.memory_state == "repaired"
            else snapshot.adapted_mission
            if memory_available
            else snapshot.default_mission
        )
        deleted = [snapshot.active_gap.gap_id, snapshot.active_gap.embedding_id] if memory_available and snapshot.active_gap else []
        return CounterfactualResult(
            same_seed="orion-seed-01",
            memory_available=memory_available,
            memory_present=present,
            memory_deleted=snapshot.default_mission,
            deleted_records=deleted,
            projection_rebuilt=True,
            conclusion=(
                "With the eligible gap removed under the same learner, concept, and seed, Orion returns to the default mission."
                if memory_available
                else "No confirmed memory exists in this snapshot, so there is no deletion counterfactual to run yet."
            ),
        )

    def _initial_snapshot(self, session_id: str) -> Snapshot:
        runtime_mode = "live" if not self.settings.enable_mock_data else "mock"
        return Snapshot(
            mode=mode_info(runtime_mode),
            concept=ONBOARDING_CONCEPT,
            current_mission=ONBOARDING_MISSION,
            default_mission=ONBOARDING_MISSION,
            adapted_mission=ONBOARDING_MISSION,
            session_id=session_id,
            learner_id=self._learner_id(session_id),
            restart_count=0,
            learner_profile=None,
            learning_goal=None,
            learning_map=empty_learning_map(runtime_mode),
            active_quest_id=None,
            map_proposal=None,
            evaluation_proposal=None,
            node_proposals=[],
            agent_mode="live" if not self.settings.enable_mock_data else "mock",
            attempt=None,
            active_gap=None,
            memory_trace=blank_trace(runtime_mode),
            intervention=intervention_for("none"),
            passport=None,
            operation=OperationStatus(state="idle", label="Ready", recoverable=False),
            memory_state="none",
            event_log=event_log(False, "none", 0, False),
        )

    def _payload(self, command: CommandRequest) -> BaseModel:
        payload_models: dict[str, type[BaseModel]] = {
            "propose-learning-map": LearningGoalInput,
            "approve-learning-map": ApproveLearningMapPayload,
            "reject-learning-map": ProposalIdPayload,
            "select-quest": SelectQuestPayload,
            "select-hypothesis": SelectHypothesisPayload,
            "submit-attempt": SubmitAttemptPayload,
            "decide-gap": DecideGapPayload,
            "request-node-proposals": ReasonPayload,
            "approve-node-proposal": ProposalIdPayload,
            "reject-node-proposal": ProposalIdPayload,
            "restart": EmptyPayload,
            "forget-gap": EmptyPayload,
        }
        try:
            return payload_models[command.type].model_validate(command.payload)
        except (KeyError, ValidationError) as error:
            raise CommandPayloadError(f"Invalid payload for {command.type}.") from error

    def _context(self, snapshot: Snapshot, attempt_id: str | None = None) -> LearningAgentContext:
        return LearningAgentContext(
            learner_id=snapshot.learner_id,
            session_id=snapshot.session_id,
            concept=snapshot.concept,
            current_mission=snapshot.current_mission,
            learning_map=snapshot.learning_map,
            learning_goal=snapshot.learning_goal,
            attempt_id=attempt_id,
            has_searchable_memory=bool(
                snapshot.active_gap
                and snapshot.active_gap.searchable
                and snapshot.memory_state in {"confirmed", "repaired"}
            ),
        )

    def _apply(self, snapshot: Snapshot, command_type: str, payload: BaseModel) -> Snapshot:
        try:
            if command_type == "propose-learning-map":
                return self._propose_map(snapshot, payload)  # type: ignore[arg-type]
            if command_type == "approve-learning-map":
                return self._approve_map(snapshot, payload)  # type: ignore[arg-type]
            if command_type == "reject-learning-map":
                return self._reject_map(snapshot, payload)  # type: ignore[arg-type]
            if command_type == "select-quest":
                return self._select_quest(snapshot, payload)  # type: ignore[arg-type]
            if command_type == "select-hypothesis":
                return self._select_hypothesis(snapshot, payload)  # type: ignore[arg-type]
            if command_type == "submit-attempt":
                return self._submit_attempt(snapshot, payload)  # type: ignore[arg-type]
            if command_type == "decide-gap":
                return self._decide_gap(snapshot, payload)  # type: ignore[arg-type]
            if command_type == "request-node-proposals":
                return self._request_nodes(snapshot, payload)  # type: ignore[arg-type]
            if command_type == "approve-node-proposal":
                return self._approve_node(snapshot, payload)  # type: ignore[arg-type]
            if command_type == "reject-node-proposal":
                return self._reject_node(snapshot, payload)  # type: ignore[arg-type]
            if command_type == "restart":
                return self._restart(snapshot)
            if command_type == "forget-gap":
                return self._forget(snapshot)
        except PolicyViolation as error:
            return self._error(snapshot, "Proposal rejected by policy", str(error))
        raise CommandPayloadError(f"Unsupported command: {command_type}")

    @staticmethod
    def _error(snapshot: Snapshot, label: str, detail: str) -> Snapshot:
        return snapshot.model_copy(
            update={
                "operation": OperationStatus(
                    state="error",
                    label=label,
                    detail=detail,
                    recoverable=True,
                )
            },
            deep=True,
        )

    @staticmethod
    def _operation(state: str, label: str, detail: str) -> OperationStatus:
        return OperationStatus(state=state, label=label, detail=detail, recoverable=False)  # type: ignore[arg-type]

    def _propose_map(self, snapshot: Snapshot, payload: LearningGoalInput) -> Snapshot:
        goal = payload.model_copy(update={
            "display_name": payload.display_name.strip(),
            "topic": payload.topic.strip(),
            "outcome": payload.outcome.strip(),
            "audience": payload.audience.strip(),
            "background": payload.background.strip(),
        })
        if not goal.display_name or not goal.topic or not goal.outcome or not goal.audience:
            return self._error(snapshot, "Complete your learner profile", "Your name, topic, outcome, and audience are required.")
        goal_concept = concept_for_goal(goal)
        proposal = self.agent.propose_learning_map(
            goal,
            self._context(snapshot.model_copy(update={"concept": goal_concept}, deep=True)),
        )
        return snapshot.model_copy(update={
            "concept": goal_concept,
            "learner_profile": LearnerProfile(display_name=goal.display_name),
            "learning_goal": goal,
            "learning_map": proposal.map,
            "map_proposal": proposal,
            "active_quest_id": None,
            "current_mission": proposal.map.starter_mission,
            "default_mission": proposal.map.starter_mission,
            "adapted_mission": adapted_mission_for_goal(goal, goal_concept.concept_id),
            "intervention": intervention_for("none", goal),
            "agent_mode": "live" if not self.settings.enable_mock_data else "mock",
            "operation": self._operation("success", "Learning map proposed", "Review and approve the small map before the first mission begins."),
        }, deep=True)

    def _approve_map(self, snapshot: Snapshot, payload: ApproveLearningMapPayload) -> Snapshot:
        proposal = snapshot.map_proposal
        if not proposal or proposal.status != "pending" or proposal.proposal_id != payload.proposal_id:
            return self._error(snapshot, "Map proposal is no longer current", "Generate a fresh proposal before approving it.")
        edited_by_id = {node.id: node for node in payload.nodes}
        approved_nodes = []
        for node in proposal.map.nodes:
            if node.id not in edited_by_id:
                continue
            edited = edited_by_id[node.id]
            label = edited.label.strip() or node.label
            approved_nodes.append(node.model_copy(update={"label": label, "status": "approved"}))
        if not 4 <= len(approved_nodes) <= 8:
            return self._error(snapshot, "Keep the map focused", "A learning map needs between 4 and 8 approved nodes.")
        approved_ids = {node.id for node in approved_nodes}
        approved_edges = [
            edge.model_copy(update={"status": "approved"})
            for edge in proposal.map.edges
            if edge.from_ in approved_ids and edge.to in approved_ids
        ]
        approved_map = proposal.map.model_copy(update={
            "revision": proposal.map.revision + 1,
            "status": "approved",
            "nodes": approved_nodes,
            "edges": approved_edges,
            "metadata": proposal.map.metadata.model_copy(update={"approval_state": "approved"}),
        }, deep=True)
        validate_learning_map(approved_map)
        goal_concept = concept_for_goal(approved_map.goal)
        first_mission = approved_map.quests[0].mission if approved_map.quests else approved_map.starter_mission
        return snapshot.model_copy(update={
            "concept": goal_concept,
            "learning_map": approved_map,
            "map_proposal": proposal.model_copy(update={"map": approved_map, "status": "approved", "metadata": proposal.metadata.model_copy(update={"approval_state": "approved"})}, deep=True),
            "active_quest_id": approved_map.quests[0].quest_id if approved_map.quests else None,
            "current_mission": first_mission,
            "default_mission": first_mission,
            "adapted_mission": adapted_mission_for_goal(approved_map.goal, goal_concept.concept_id),
            "intervention": intervention_for("none", approved_map.goal),
            "operation": self._operation("success", "Learning map approved", "The approved map is now learner-controlled. No gap is searchable yet."),
        }, deep=True)

    def _reject_map(self, snapshot: Snapshot, payload: ProposalIdPayload) -> Snapshot:
        proposal = snapshot.map_proposal
        if not proposal or proposal.proposal_id != payload.proposal_id:
            return snapshot
        rejected = proposal.model_copy(update={"status": "rejected", "metadata": proposal.metadata.model_copy(update={"approval_state": "rejected"})}, deep=True)
        runtime_mode = "live" if not self.settings.enable_mock_data else "mock"
        return snapshot.model_copy(update={
            "concept": concept_for_goal(proposal.map.goal),
            "learning_map": empty_learning_map_for_goal(proposal.map.goal, runtime_mode),
            "active_quest_id": None,
            "map_proposal": rejected,
            "operation": self._operation("success", "Map proposal set aside", "The proposal will not shape memory."),
        }, deep=True)

    def _select_quest(self, snapshot: Snapshot, payload: SelectQuestPayload) -> Snapshot:
        if snapshot.learning_map.status != "approved":
            return self._error(snapshot, "Approve a learning map first", "A quest can only be selected from an approved learning map.")
        if snapshot.operation.state == "pending" or (
            snapshot.attempt is not None and snapshot.memory_state == "hypothesis"
        ):
            return self._error(snapshot, "Finish the current teach-back first", "Resolve the current teach-back before changing its mission context.")
        quest = next((item for item in snapshot.learning_map.quests if item.quest_id == payload.quest_id), None)
        if quest is None:
            return self._error(snapshot, "Quest is not available", "That quest does not belong to this learner's approved map.")
        return snapshot.model_copy(
            update={
                "active_quest_id": quest.quest_id,
                "current_mission": quest.mission,
                "operation": self._operation("success", "Quest selected", f"Teach-back is now using the {quest.label.lower()} mission."),
            },
            deep=True,
        )

    def _submit_attempt(
        self,
        snapshot: Snapshot,
        payload: SubmitAttemptPayload,
        *,
        allow_pending: bool = False,
    ) -> Snapshot:
        if snapshot.learning_map.status != "approved":
            return self._error(snapshot, "Approve a learning map first", "A teach-back needs an approved learning map.")
        if snapshot.operation.state == "pending" and not allow_pending:
            return self._error(
                snapshot,
                "Evaluation is still running",
                "Wait for the current teach-back evaluation to complete before submitting another attempt.",
            )
        if snapshot.attempt is not None and snapshot.memory_state == "hypothesis":
            return self._error(
                snapshot,
                "Review the current hypotheses first",
                "Select or dismiss the current teach-back hypothesis before starting another attempt.",
            )
        response_text = payload.response_text.strip()
        if len(response_text) < 12:
            return self._error(snapshot, "Add a little more explanation", "A teach-back needs at least one complete thought.")
        event_id = f"attempt-{snapshot.restart_count + 1:03d}"
        evaluation = self.agent.evaluate_teach_back(payload, self._context(snapshot, event_id))
        evaluation = self._normalize_evaluation(snapshot, evaluation, event_id)
        timestamp = MOCK_TIME if self.settings.enable_mock_data else datetime.now(UTC).isoformat().replace("+00:00", "Z")

        # A complete rubric result is a successful learning event, not a new
        # defect. Keep the attempt for provenance, but do not manufacture a
        # gap, vector, practice proposal, or Passport star from it.
        if evaluation.evaluation_result and evaluation.evaluation_result.status == "accepted":
            retained_gap = snapshot.active_gap if snapshot.memory_state in {"confirmed", "repaired"} else None
            retained_state = snapshot.memory_state if retained_gap is not None else "none"
            attempt = Attempt(
                event_id=event_id,
                session_id=snapshot.session_id,
                learner_id=snapshot.learner_id,
                concept_id=snapshot.concept.concept_id,
                mission_id=snapshot.current_mission.mission_id,
                prompt_version="mission-v1",
                response_text=response_text,
                confidence=payload.confidence,
                created_at=timestamp,
                observations=evaluation.observations,
                evidence=evaluation.evidence,
                gap_proposal=None,
                gap_proposals=[],
                peer_question=snapshot.intervention.peer_question,
                peer_response=payload.peer_response,
            )
            next_snapshot = snapshot.model_copy(update={
                "attempt": attempt,
                "active_gap": retained_gap,
                "evaluation_proposal": evaluation,
                "memory_state": retained_state,
                "operation": self._operation("success", "Teach-back accepted", "All required moves are present. No practice gap or additional star was created."),
            }, deep=True)
            return next_snapshot.model_copy(update={"event_log": event_log(True, retained_state, snapshot.restart_count, False)}, deep=True)

        candidates = evaluation.gap_proposals
        if not candidates:
            return self._error(
                snapshot,
                "Teach-back needs review",
                "The rubric did not produce a bounded hypothesis candidate.",
            )
        legacy_gap = candidates[0] if len(candidates) == 1 else None
        review_gap_id = legacy_gap.gap_id if legacy_gap else f"pending-{event_id}"
        hypothesis_intervention = intervention_for("hypothesis", snapshot.learning_goal, review_gap_id)
        attempt = Attempt(
            event_id=event_id,
            session_id=snapshot.session_id,
            learner_id=snapshot.learner_id,
            concept_id=snapshot.concept.concept_id,
            mission_id=snapshot.current_mission.mission_id,
            prompt_version="mission-v1",
            response_text=response_text,
            confidence=payload.confidence,
            created_at=timestamp,
            observations=evaluation.observations,
            evidence=evaluation.evidence,
            gap_proposal=legacy_gap,
            gap_proposals=candidates,
            peer_question=snapshot.intervention.peer_question,
            peer_response=payload.peer_response,
        )
        next_snapshot = snapshot.model_copy(update={
            "attempt": attempt,
            "active_gap": None,
            "evaluation_proposal": evaluation,
            "intervention": hypothesis_intervention,
            "memory_state": "hypothesis",
            "operation": self._operation(
                "success",
                "Teach-back needs review",
                f"{len(candidates)} bounded hypothesis candidate{'s' if len(candidates) != 1 else ''} await learner selection before any memory becomes active.",
            ),
        }, deep=True)
        return next_snapshot.model_copy(update={"event_log": event_log(True, "hypothesis", snapshot.restart_count, False)}, deep=True)

    def _normalize_evaluation(self, snapshot: Snapshot, evaluation: EvaluationProposal, event_id: str) -> EvaluationProposal:
        """Apply the rubric-owned candidate policy to mock and live output."""

        result = score_teach_back(
            snapshot.current_mission.required_moves,
            evaluation.rubric_observations,
        )
        candidates = build_gap_candidates(
            snapshot.current_mission.required_moves,
            evaluation.rubric_observations,
            event_id=event_id,
            provider_gap=evaluation.gap_proposal,
        )
        normalized = evaluation.model_copy(
            update={
                "evaluation_result": result,
                "gap_proposal": candidates[0] if len(candidates) == 1 else None,
                "gap_proposals": candidates,
                "selected_candidate_id": None,
            },
            deep=True,
        )
        return validate_evaluation(normalized)

    def _select_hypothesis(self, snapshot: Snapshot, payload: SelectHypothesisPayload) -> Snapshot:
        evaluation = snapshot.evaluation_proposal
        if not snapshot.attempt or not evaluation or not evaluation.gap_proposals:
            return self._error(snapshot, "No hypothesis candidates", "Submit a teach-back before selecting a hypothesis.")
        if snapshot.memory_state == "forgotten":
            return self._error(snapshot, "Memory was forgotten", "Start a new teach-back before selecting a hypothesis.")
        candidate = next(
            (item for item in evaluation.gap_proposals if item.candidate_id == payload.candidate_id),
            None,
        )
        if candidate is None:
            return self._error(snapshot, "Hypothesis is not available", "Select one of the candidates from this teach-back.")
        if snapshot.active_gap is not None:
            if evaluation.selected_candidate_id == candidate.candidate_id:
                return snapshot.model_copy(
                    update={
                        "operation": self._operation("success", "Hypothesis already selected", "Only the selected hypothesis can become active memory."),
                    },
                    deep=True,
                )
            return self._error(snapshot, "One hypothesis is already active", "Dismiss or resolve the selected hypothesis before choosing another.")

        timestamp = MOCK_TIME if self.settings.enable_mock_data else datetime.now(UTC).isoformat().replace("+00:00", "Z")
        hypothesis_intervention = intervention_for("hypothesis", snapshot.learning_goal, candidate.gap_id)
        gap_record = GapRecord(
            gap_id=candidate.gap_id,
            type=candidate.type,
            label=candidate.label,
            plain_language=candidate.plain_language,
            confidence=candidate.confidence,
            evidence_event_id=candidate.evidence_event_id,
            status="HYPOTHESIS",
            first_observed_at=timestamp,
            last_observed_at=timestamp,
            intervention_id=hypothesis_intervention.intervention_id,
            embedding_id=f"embedding-{candidate.gap_id}",
            searchable=False,
        )
        selected_attempt = snapshot.attempt.model_copy(
            update={"gap_proposal": candidate},
            deep=True,
        )
        selected_evaluation = evaluation.model_copy(
            update={"selected_candidate_id": candidate.candidate_id},
            deep=True,
        )
        return snapshot.model_copy(
            update={
                "attempt": selected_attempt,
                "active_gap": gap_record,
                "evaluation_proposal": selected_evaluation,
                "intervention": hypothesis_intervention,
                "memory_state": "hypothesis",
                "operation": self._operation("success", "Hypothesis selected", "Only this learner-selected hypothesis is active; it is still not searchable."),
            },
            deep=True,
        ).model_copy(update={"event_log": event_log(True, "hypothesis", snapshot.restart_count, False)}, deep=True)

    def _decide_gap(self, snapshot: Snapshot, payload: DecideGapPayload) -> Snapshot:
        if not snapshot.attempt or not snapshot.active_gap or snapshot.memory_state == "forgotten":
            return self._error(snapshot, "Nothing to decide yet", "Select a teach-back hypothesis before deciding a gap.")
        if snapshot.evaluation_proposal and snapshot.evaluation_proposal.gap_proposals:
            selected_id = snapshot.evaluation_proposal.selected_candidate_id
            selected = next(
                (item for item in snapshot.evaluation_proposal.gap_proposals if item.candidate_id == selected_id),
                None,
            )
            if selected is None or selected.gap_id != snapshot.active_gap.gap_id:
                return self._error(snapshot, "Select one hypothesis first", "Only the learner-selected hypothesis can be confirmed or dismissed.")
        previous = snapshot.active_gap
        status = "CONFIRMED" if payload.decision in {"accept", "correct"} else "DISMISSED" if payload.decision == "dismiss" else "HYPOTHESIS"
        corrected = payload.corrected_value.strip() if payload.corrected_value and payload.corrected_value.strip() else previous.corrected_value
        gap = previous.model_copy(update={"status": status, "corrected_value": corrected, "connection": payload.connection or previous.connection, "searchable": status == "CONFIRMED"})
        if status == "CONFIRMED" and not self.settings.enable_mock_data:
            # A confirmed vector is immutable. Re-confirmation or correction
            # receives a new embedding identity; the repository tombstones the
            # prior vector in the same transaction.
            gap = gap.model_copy(
                update={"embedding_id": f"{previous.embedding_id}-v{snapshot.snapshot_version + 1}"}
            )
        memory_state = "confirmed" if status == "CONFIRMED" else "dismissed" if status == "DISMISSED" else "hypothesis"
        passport = self._passport(snapshot, gap) if status == "CONFIRMED" else None
        evaluation = snapshot.evaluation_proposal
        if evaluation:
            approval = "approved" if status == "CONFIRMED" else "rejected" if status == "DISMISSED" else "pending"
            evaluation = evaluation.model_copy(update={"metadata": evaluation.metadata.model_copy(update={"approval_state": approval})})
        next_snapshot = snapshot.model_copy(update={
            "active_gap": gap,
            "passport": passport,
            "evaluation_proposal": evaluation,
            "intervention": intervention_for(memory_state, snapshot.learning_goal, gap.gap_id),
            "memory_trace": blank_trace(),
            "memory_state": memory_state,
            "operation": self._operation("success", "Gap confirmed" if status == "CONFIRMED" else "Gap dismissed" if status == "DISMISSED" else "Gap held for later", "This learner-controlled gap can now guide the next mission." if status == "CONFIRMED" else "This interpretation will not silently become active memory."),
        }, deep=True)
        return next_snapshot.model_copy(update={"event_log": event_log(True, memory_state, snapshot.restart_count, passport is not None)}, deep=True)

    def _confirmed_memory_vector(self, snapshot: Snapshot, gap: GapRecord) -> VectorEmbedding:
        embed_memory = getattr(self.agent, "embed_memory", None)
        if not callable(embed_memory):
            raise BackendUnavailable("live embedding provider is not configured")
        try:
            embedding = embed_memory(gap.corrected_value or gap.plain_language)
            embedding_model = (
                getattr(self.settings, "active_embedding_model", None)
                or getattr(self.settings, "embedding_model", None)
                or "configured"
            )
            return VectorEmbedding(
                embedding_id=storage_id(snapshot.learner_id, "embedding", gap.embedding_id),
                learner_id=snapshot.learner_id,
                concept_id=snapshot.concept.concept_id,
                source_event_id=gap.evidence_event_id,
                gap_id=storage_id(snapshot.learner_id, "gap", gap.gap_id),
                embedding=tuple(embedding),
                embedding_model=str(embedding_model),
                memory_status=gap.status,
                searchable=True,
                consented=True,
            )
        except BackendUnavailable:
            raise
        except Exception as error:
            raise BackendUnavailable("live vector memory indexing failed") from error

    def _request_nodes(self, snapshot: Snapshot, payload: ReasonPayload) -> Snapshot:
        if snapshot.learning_map.status != "approved":
            return self._error(snapshot, "Approve a learning map first", "A recommendation needs an approved map.")
        # Practice growth is a consequence of a learner's current teach-back,
        # not a standalone recommendation endpoint. Keep this guard before the
        # agent and policy calls so an absent evaluation cannot create or reuse
        # a pending proposal, even if stale proposal data exists in a snapshot.
        if snapshot.attempt is None or snapshot.evaluation_proposal is None:
            return self._error(
                snapshot,
                "Complete a teach-back first",
                "A practice recommendation needs the current teach-back and its evaluation.",
            )
        proposals = self.agent.propose_next_nodes(payload.reason, self._context(snapshot, snapshot.attempt.event_id if snapshot.attempt else None))
        bounded = bound_practice_proposals(
            learning_map=snapshot.learning_map,
            evaluation=snapshot.evaluation_proposal,
            existing_proposals=snapshot.node_proposals,
            incoming_proposals=proposals,
        )
        operation_label = {
            "proposed": "Practice node proposed",
            "reused": "Practice node slot reused",
            "suppressed": "Practice node not added",
        }[bounded.action]
        return snapshot.model_copy(update={
            "node_proposals": list(bounded.proposals),
            "operation": self._operation("success", operation_label, bounded.reason),
        }, deep=True)

    def _approve_node(self, snapshot: Snapshot, payload: ProposalIdPayload) -> Snapshot:
        proposal = next((item for item in snapshot.node_proposals if item.proposal_id == payload.proposal_id), None)
        if not proposal or proposal.metadata.approval_state != "pending":
            return snapshot
        if (
            proposal.node.kind == "practice"
            and proposal.node.id not in {item.id for item in snapshot.learning_map.nodes}
            and approved_practice_node_count(snapshot.learning_map) >= MAX_APPROVED_PRACTICE_NODES
        ):
            return self._error(
                snapshot,
                "Practice node limit reached",
                "Orion keeps at most three approved practice nodes in the active map.",
            )
        node = proposal.node.model_copy(update={"status": "approved"})
        existing_ids = {item.id for item in snapshot.learning_map.nodes}
        nodes = [node if item.id == node.id else item for item in snapshot.learning_map.nodes]
        if node.id not in existing_ids:
            nodes.append(node)
        mission_node = next((item for item in nodes if item.kind == "mission"), nodes[0] if nodes else None)
        edges = list(snapshot.learning_map.edges)
        if mission_node and mission_node.id != node.id and not any(edge.id == f"edge-{mission_node.id}-{node.id}" for edge in edges):
            from ..contracts.models import LearningMapEdge

            edges.append(LearningMapEdge(id=f"edge-{mission_node.id}-{node.id}", from_=mission_node.id, to=node.id, relation="leads-to", status="approved"))
        approved_map = snapshot.learning_map.model_copy(update={"revision": snapshot.learning_map.revision + 1, "nodes": nodes, "edges": edges}, deep=True)
        selected_set = _recommendation_set_id(proposal)
        updated_proposals = []
        for item in snapshot.node_proposals:
            if item.proposal_id == payload.proposal_id:
                updated_proposals.append(
                    item.model_copy(
                        update={
                            "node": node,
                            "metadata": item.metadata.model_copy(update={"approval_state": "approved"}),
                        },
                        deep=True,
                    )
                )
            elif (
                item.node.kind == "practice"
                and item.metadata.approval_state == "pending"
                and _recommendation_set_id(item) == selected_set
            ):
                updated_proposals.append(
                    item.model_copy(
                        update={
                            "node": item.node.model_copy(update={"status": "rejected"}),
                            "metadata": item.metadata.model_copy(update={"approval_state": "rejected"}),
                        },
                        deep=True,
                    )
                )
            else:
                updated_proposals.append(item)
        return snapshot.model_copy(update={
            "learning_map": approved_map,
            "node_proposals": updated_proposals,
            "operation": self._operation("success", "Practice node approved", "The new node is now part of the learner-controlled map."),
        }, deep=True)

    def _reject_node(self, snapshot: Snapshot, payload: ProposalIdPayload) -> Snapshot:
        proposals = [
            item.model_copy(update={"node": item.node.model_copy(update={"status": "rejected"}), "metadata": item.metadata.model_copy(update={"approval_state": "rejected"})}, deep=True) if item.proposal_id == payload.proposal_id else item
            for item in snapshot.node_proposals
        ]
        return snapshot.model_copy(update={
            "node_proposals": proposals,
            "operation": self._operation("success", "Practice node dismissed", "The recommendation stays outside the active map."),
        }, deep=True)

    def _restart(self, snapshot: Snapshot) -> Snapshot:
        eligible = bool(snapshot.active_gap and snapshot.active_gap.searchable and snapshot.memory_state in {"confirmed", "repaired"})
        restart_count = snapshot.restart_count + 1
        current = (
            repaired_mission_for_goal(snapshot.learning_goal, snapshot.concept.concept_id)
            if eligible and snapshot.memory_state == "repaired" and snapshot.learning_goal
            else REPAIRED_MISSION
            if eligible and snapshot.memory_state == "repaired"
            else snapshot.adapted_mission
            if eligible
            else snapshot.default_mission
        )
        trace: MemoryTrace = snapshot.memory_trace
        if eligible and snapshot.active_gap and snapshot.attempt:
            summary = snapshot.active_gap.corrected_value or snapshot.active_gap.plain_language
            trace = (
                self._live_retrieval_trace(snapshot, summary)
                if not self.settings.enable_mock_data
                else retrieval_trace(
                    snapshot.learner_id,
                    snapshot.active_gap.gap_id,
                    snapshot.active_gap.embedding_id,
                    snapshot.attempt.event_id,
                    summary,
                    snapshot.active_gap.status,
                    snapshot.concept.concept_id,
                )
            )
        else:
            trace = blank_trace()
        next_snapshot = snapshot.model_copy(update={
            "restart_count": restart_count,
            "active_quest_id": None if eligible else (snapshot.learning_map.quests[0].quest_id if snapshot.learning_map.quests else None),
            "current_mission": current,
            "memory_trace": trace,
            "intervention": intervention_for(
                snapshot.memory_state if eligible else "none",
                snapshot.learning_goal,
                snapshot.active_gap.gap_id if snapshot.active_gap else None,
            ),
            "operation": self._operation("success", "Application restarted", "Loaded the eligible memory projection." if eligible else "No active gap was eligible, so the default mission returned."),
        }, deep=True)
        return next_snapshot.model_copy(update={"event_log": event_log(bool(snapshot.attempt), snapshot.memory_state, restart_count, bool(snapshot.passport))}, deep=True)

    def _live_retrieval_trace(self, snapshot: Snapshot, summary: str) -> MemoryTrace:
        if self.mcp_client is None or self.vector_store is None:
            raise BackendUnavailable("CockroachDB Managed MCP and vector retrieval are not configured")
        embed_memory = getattr(self.agent, "embed_memory", None)
        if not callable(embed_memory):
            raise BackendUnavailable("live embedding provider is not configured")
        try:
            mcp_result = asyncio.run(
                self.mcp_client.retrieve(
                    McpRetrievalRequest(
                        tool_name="search_approved_memory",
                        learner_id=snapshot.learner_id,
                        concept_id=snapshot.concept.concept_id,
                        limit=8,
                    )
                )
            )
            vector_results = self.vector_store.search(
                embed_memory(summary),
                VectorSearchFilters(
                    learner_id=snapshot.learner_id,
                    concept_id=snapshot.concept.concept_id,
                    allowed_statuses=("CONFIRMED", "REPAIRED"),
                    require_searchable=True,
                    require_consented=True,
                    limit=8,
                ),
            )
        except Exception as error:
            raise BackendUnavailable("live memory retrieval failed") from error

        from ..contracts.models import RetrievalCandidate, RetrievalFilters, ToolCall

        candidates = [
            RetrievalCandidate(
                candidate_id=result.embedding_id,
                event_id=result.source_event_id,
                summary=summary,
                similarity=max(0.0, min(1.0, 1.0 - result.distance)),
                filters=RetrievalFilters(
                    learner_id=result.learner_id,
                    concept_id=result.concept_id,
                    status=result.memory_status,  # type: ignore[arg-type]
                    consent="allowed",
                ),
            )
            for result in vector_results
        ]
        return MemoryTrace(
            trace_id=f"trace-live-{snapshot.attempt.event_id}",
            retrieved_at=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
            source="cockroachdb-managed-mcp",
            relational_lookup="CockroachDB filtered retrieval: approved/repaired, consented, searchable, not tombstoned.",
            vector_lookup="CockroachDB cosine vector search with learner and concept prefix filters.",
            tool_calls=[
                ToolCall(
                    name="CockroachDB Managed MCP",
                    status="complete",
                    detail=(
                        f"Read-only {mcp_result.provider_tool_name or mcp_result.tool_name} retrieval "
                        f"for {mcp_result.tool_name} returned {len(mcp_result.records)} records."
                    ),
                ),
                ToolCall(
                    name="Distributed Vector Index",
                    status="complete",
                    detail=f"CockroachDB vector search returned {len(vector_results)} eligible candidates.",
                ),
            ],
            candidates=candidates,
            selected_event_id=candidates[0].event_id if candidates else snapshot.attempt.event_id,
        )

    def _forget(self, snapshot: Snapshot) -> Snapshot:
        gap = snapshot.active_gap.model_copy(update={"status": "FORGOTTEN", "searchable": False}) if snapshot.active_gap else None
        next_snapshot = snapshot.model_copy(update={
            "active_gap": gap,
            "memory_state": "forgotten",
            "active_quest_id": snapshot.learning_map.quests[0].quest_id if snapshot.learning_map.quests else None,
            "current_mission": snapshot.default_mission,
            "intervention": intervention_for("none", snapshot.learning_goal, gap.gap_id if gap else None),
            "memory_trace": blank_trace(
                "live" if not self.settings.enable_mock_data else "mock"
            ),
            "operation": self._operation("success", "Memory forgotten", "The gap projection and its searchable embedding are excluded from future retrieval."),
        }, deep=True)
        return next_snapshot.model_copy(update={"event_log": event_log(bool(snapshot.attempt), "forgotten", snapshot.restart_count, bool(snapshot.passport))}, deep=True)

    def _passport(self, snapshot: Snapshot, gap: GapRecord) -> Passport:
        assert snapshot.attempt is not None
        artifact_id = f"passport-{snapshot.attempt.event_id}"
        artifact_key = self._passport_artifact_key(snapshot)
        payload = {"attempt": model_payload(snapshot.attempt), "gap": model_payload(gap)}
        encoded_payload = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
        checksum = artifact_checksum(payload) if self.settings.enable_mock_data else ""
        version_id = "mock-version-1" if self.settings.enable_mock_data else ""
        artifact_status = "created"
        failure_message: str | None = None
        storage_label = "S3 artifact layer (simulated)"
        if not self.settings.enable_mock_data:
            storage_label = "LocalStack artifact layer" if self.object_store_provider == "localstack" else "S3 artifact layer"
            if self.object_store is None:
                artifact_status = "failed"
                failure_message = "Object store is not configured"
            else:
                try:
                    ensure_bucket = getattr(self.object_store, "ensure_bucket", None)
                    if callable(ensure_bucket):
                        ensure_bucket()
                    stored = self.object_store.put_artifact(
                        artifact_key,
                        encoded_payload,
                        content_type="application/json",
                        metadata={"source-event-id": snapshot.attempt.event_id},
                    )
                    if stored.key != artifact_key:
                        raise ValueError("Object store returned a different artifact key")
                    if not stored.version_id or stored.version_id == "null":
                        raise ValueError("Object store did not return a version id")
                    if not stored.checksum_sha256:
                        raise ValueError("Object store did not return a checksum")
                    version_id = stored.version_id
                    checksum = stored.checksum_sha256
                except InfrastructureUnavailableError as error:
                    artifact_status = "failed"
                    version_id = ""
                    checksum = ""
                    failure_message = str(error)
                except Exception:
                    artifact_status = "failed"
                    version_id = ""
                    checksum = ""
                    failure_message = "Object store upload failed"
        created_at = MOCK_TIME if self.settings.enable_mock_data else datetime.now(UTC).isoformat().replace("+00:00", "Z")
        goal = snapshot.learning_goal
        if goal is None:
            title = "Teach-Back Passport / Correlation and causation"
            summary = (
                "A learner-controlled record of the explanation move, decision, and next mission."
                if not self.settings.enable_mock_data
                else "A deterministic mock record of the explanation move, learner decision, and next mission."
            )
            learner_takeaway = "When two events rise together, ask what else changed and how that factor affects both."
            passport_intervention = intervention_for("confirmed")
        else:
            topic = compact_text(goal.topic)
            outcome = compact_text(goal.outcome)
            audience = compact_text(goal.audience)
            background = compact_text(goal.background, limit=180)
            context_text = f" Grounded in {background}." if background else ""
            title = f"Teach-Back Passport / {topic}"
            summary = f"A learner-controlled record of how {topic} was explained for {audience}, connected to {outcome}.{context_text}"
            learner_takeaway = f"To help {audience} {outcome}, explain {topic} with a concrete example and name the evidence you would inspect next.{context_text}"
            passport_intervention = intervention_for("confirmed", goal, gap.gap_id)
        return Passport(
            manifest=ArtifactManifest(
                passport_version=1,
                artifact_id=artifact_id,
                source_event_ids=[snapshot.attempt.event_id],
                s3_key=artifact_key,
                version_id=version_id,
                checksum=checksum,
                created_at=created_at,
                status=artifact_status,
                storage_label=storage_label,  # type: ignore[arg-type]
                failure_message=failure_message,
            ),
            title=title,
            summary=summary,
            mission=snapshot.current_mission,
            evidence=snapshot.attempt.evidence,
            gap=gap,
            intervention=passport_intervention,
            learner_takeaway=learner_takeaway,
        )

    @staticmethod
    def _passport_artifact_key(snapshot: Snapshot) -> str:
        assert snapshot.attempt is not None
        return f"passports/{snapshot.learner_id}/{snapshot.attempt.event_id}.json"

    def _learner_id(self, session_id: str) -> str:
        """Derive a stable anonymous tenant id without exposing the session id."""

        if self.settings.enable_mock_data:
            return "learner-demo-001"
        secret = self.settings.session_signing_secret.get_secret_value() if self.settings.session_signing_secret else ""
        digest = hmac.new(secret.encode("utf-8"), session_id.encode("utf-8"), hashlib.sha256).hexdigest() if secret else hashlib.sha256(session_id.encode("utf-8")).hexdigest()
        return f"learner-anon-{digest[:32]}"

    def _cleanup_failed_artifact(self, snapshot: Snapshot) -> None:
        if self.settings.enable_mock_data or not snapshot.passport or self.object_store is None:
            return
        manifest = snapshot.passport.manifest
        if manifest.status != "created" or not manifest.version_id:
            return
        delete_artifact = getattr(self.object_store, "delete_artifact", None)
        if not callable(delete_artifact):
            return
        try:
            delete_artifact(manifest.s3_key, version_id=manifest.version_id)
        except Exception:
            return
