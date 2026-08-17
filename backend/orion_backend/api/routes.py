from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Header, HTTPException, Request, status
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse

from ..application.service import BackendUnavailable, CommandPayloadError, OrionService
from ..contracts.commands import CommandRequest
from ..contracts.models import (
    CounterfactualResult,
    HealthStatus,
    Passport,
    RuntimeStatus,
    SessionGrant,
    Snapshot,
)
from ..contracts.reset import LearnerEraseResponse
from ..errors import InfrastructureError
from ..infrastructure.mock_repository import IdempotencyConflict, SnapshotConflict
from .session_auth import issue_session, verify_session

router = APIRouter()


def snapshot_response(snapshot: Snapshot) -> JSONResponse:
    """Keep the nullable teach-back result field in the public JSON contract.

    The rest of the snapshot remains compact and excludes unrelated optional
    values. FastAPI's recursive ``exclude_none`` would otherwise remove
    ``evaluationResult.nextMove`` when an accepted result has no next move,
    making the frontend schema reject a valid live response.
    """

    payload = jsonable_encoder(snapshot, by_alias=True, exclude_none=True)
    evaluation_proposal = payload.get("evaluationProposal")
    if isinstance(evaluation_proposal, dict):
        evaluation_result = evaluation_proposal.get("evaluationResult")
        if isinstance(evaluation_result, dict):
            evaluation_result.setdefault("nextMove", None)
    # Returning a Response is necessary to preserve this one intentional null
    # field while keeping unrelated optional values compact. Validate the
    # final public payload first so this escape hatch cannot bypass the typed
    # Snapshot contract for malformed repository/provider data.
    Snapshot.model_validate(payload)
    return JSONResponse(content=payload)


def service_from(request: Request) -> OrionService:
    return request.app.state.orion_service


def recover_pending_evaluation(service: OrionService, session_id: str, current: Snapshot) -> Snapshot:
    """Repair a stale evaluation when either polling or page reload reaches us."""

    if current.operation.state != "pending" or not current.operation.job_id:
        return current
    get_job = getattr(service.repository, "get_evaluation_job", None)
    if not callable(get_job):
        return current
    job = get_job(current.operation.job_id)
    if job is None or job.session_id != session_id:
        return current
    if job.status in {"queued", "running"}:
        return service.expire_stale_evaluation_job(job.job_id)
    if job.status == "failed":
        return service.fail_evaluation_job(job.job_id)
    return current


def require_session(request: Request, session_id: str, session_token: str | None) -> None:
    """Require the signed grant only for the explicit live runtime."""

    settings = service_from(request).settings
    if settings.enable_mock_data:
        return
    secret = settings.session_signing_secret.get_secret_value() if settings.session_signing_secret else ""
    if not secret:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="live session signing is not configured",
        )
    if not session_token or not verify_session(secret, session_id, session_token):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="a valid Orion session token is required",
            headers={"WWW-Authenticate": "Bearer"},
        )


@router.get("/healthz", response_model=HealthStatus)
def health() -> HealthStatus:
    """Liveness only: prove the HTTP process can answer without provider calls."""

    return HealthStatus()


@router.get("/readyz", response_model=HealthStatus)
def readiness(request: Request) -> HealthStatus:
    """Readiness: refuse traffic when live provider construction failed.

    This stays configuration-oriented rather than probing CockroachDB, MCP,
    S3, or Bedrock on every load-balancer request. Provider calls still surface
    their typed failures through the normal application routes.
    """

    service = service_from(request)
    if not service.settings.enable_mock_data and service.live_error:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="orion backend provider configuration is not ready",
        )
    return HealthStatus()


@router.get("/api/v1/runtime", response_model=RuntimeStatus, response_model_exclude_none=True)
def runtime(request: Request) -> RuntimeStatus:
    return service_from(request).runtime_status()


@router.post("/api/v1/sessions", response_model=SessionGrant)
def create_session(request: Request) -> SessionGrant:
    settings = service_from(request).settings
    if settings.enable_mock_data:
        # The browser does not use HTTP for mock/replay, but retaining a
        # deterministic local endpoint keeps the contract easy to probe.
        return SessionGrant(
            session_id="orion-local-session",
            session_token="local-session",
            expires_at="9999-12-31T23:59:59+00:00",
        )
    secret = settings.session_signing_secret.get_secret_value() if settings.session_signing_secret else ""
    if not secret:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="live session signing is not configured",
        )
    grant = issue_session(secret, ttl_seconds=settings.session_ttl_seconds)
    return SessionGrant(
        session_id=grant.session_id,
        session_token=grant.session_token,
        expires_at=grant.expires_at.isoformat().replace("+00:00", "Z"),
    )


@router.delete("/api/v1/sessions/{session_id}", response_model=LearnerEraseResponse)
def erase_session(
    session_id: str,
    request: Request,
    session_token: Annotated[str | None, Header(alias="X-Orion-Session-Token")] = None,
) -> LearnerEraseResponse:
    """Erase only the learner partition bound to the signed session."""

    require_session(request, session_id, session_token)
    try:
        result = service_from(request).erase_session(session_id)
    except (BackendUnavailable, InfrastructureError) as error:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(error)) from error
    return LearnerEraseResponse(deleted_artifact_count=result.deleted_artifact_count)


@router.get("/api/v1/sessions/{session_id}/snapshot", response_model=Snapshot, response_model_exclude_none=True)
def snapshot(
    session_id: str,
    request: Request,
    session_token: Annotated[str | None, Header(alias="X-Orion-Session-Token")] = None,
) -> JSONResponse:
    require_session(request, session_id, session_token)
    try:
        service = service_from(request)
        current = recover_pending_evaluation(service, session_id, service.get_snapshot(session_id))
        return snapshot_response(current)
    except (BackendUnavailable, InfrastructureError) as error:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(error)) from error


@router.post("/api/v1/sessions/{session_id}/commands", response_model=Snapshot, response_model_exclude_none=True)
def command(
    session_id: str,
    command_request: CommandRequest,
    request: Request,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
    session_token: Annotated[str | None, Header(alias="X-Orion-Session-Token")] = None,
) -> JSONResponse:
    require_session(request, session_id, session_token)
    service = service_from(request)
    try:
        result = service.execute(session_id, command_request, idempotency_key)
        job_id = result.operation.job_id if result.operation.state == "pending" else None
        if command_request.type in {"submit-attempt", "propose-learning-map"} and job_id:
            dispatcher = getattr(request.app.state, "orion_evaluation_dispatcher", None)
            if dispatcher is None:
                # Never leave a durable job queued with no worker target: the
                # browser would otherwise poll a pending operation forever.
                result = service.fail_evaluation_job(job_id)
            else:
                try:
                    dispatcher.enqueue(job_id)
                except Exception:
                    # Keep queue failures visible through the same pollable
                    # snapshot contract instead of leaking a provider exception.
                    result = service.fail_evaluation_job(job_id)
        return snapshot_response(result)
    except (BackendUnavailable, InfrastructureError) as error:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(error)) from error
    except SnapshotConflict as error:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(error)) from error
    except IdempotencyConflict as error:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(error)) from error
    except CommandPayloadError as error:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(error)) from error


@router.get(
    "/api/v1/sessions/{session_id}/evaluations/{job_id}",
    response_model=Snapshot,
    response_model_exclude_none=True,
)
def evaluation(
    session_id: str,
    job_id: str,
    request: Request,
    session_token: Annotated[str | None, Header(alias="X-Orion-Session-Token")] = None,
) -> JSONResponse:
    """Return the pending or completed snapshot for one live evaluation."""

    require_session(request, session_id, session_token)
    service = service_from(request)
    get_job = getattr(service.repository, "get_evaluation_job", None)
    try:
        job = get_job(job_id) if callable(get_job) else None
        if job is None or job.session_id != session_id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Evaluation job not found.")
        current = recover_pending_evaluation(service, session_id, service.get_snapshot(session_id))
        return snapshot_response(current)
    except HTTPException:
        raise
    except (BackendUnavailable, InfrastructureError) as error:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(error)) from error


@router.get("/api/v1/sessions/{session_id}/counterfactual", response_model=CounterfactualResult, response_model_exclude_none=True)
def counterfactual(
    session_id: str,
    request: Request,
    session_token: Annotated[str | None, Header(alias="X-Orion-Session-Token")] = None,
) -> CounterfactualResult:
    require_session(request, session_id, session_token)
    try:
        return service_from(request).counterfactual(session_id)
    except (BackendUnavailable, InfrastructureError) as error:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(error)) from error


@router.get("/api/v1/passports/{passport_id}", response_model=Passport, response_model_exclude_none=True)
def passport(passport_id: str, request: Request) -> Passport:
    if not service_from(request).settings.enable_mock_data:
        raise HTTPException(status_code=status.HTTP_410_GONE, detail="passport retrieval must be session-scoped")
    try:
        result = service_from(request).get_passport(passport_id)
    except (BackendUnavailable, InfrastructureError) as error:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(error)) from error
    if result is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Passport not found.")
    return result


@router.get("/api/v1/sessions/{session_id}/passports/{passport_id}", response_model=Passport, response_model_exclude_none=True)
def session_passport(
    session_id: str,
    passport_id: str,
    request: Request,
    session_token: Annotated[str | None, Header(alias="X-Orion-Session-Token")] = None,
) -> Passport:
    require_session(request, session_id, session_token)
    try:
        result = service_from(request).get_passport(passport_id, session_id=session_id)
    except (BackendUnavailable, InfrastructureError) as error:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(error)) from error
    if result is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Passport not found.")
    return result
