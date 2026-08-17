"""AWS Lambda adapter for the existing Orion FastAPI application.

The Lambda environment contains only the Secrets Manager ARN. Provider values
are fetched during cold-start before FastAPI is imported, so
``lambda:GetFunctionConfiguration`` cannot disclose database URLs, MCP tokens,
or session-signing material.
"""

from __future__ import annotations

import asyncio
import json
import os
from typing import Any

import boto3
from mangum import Mangum

_BASE_SECRET_FIELDS = (
    "DATABASE_URL",
    "COCKROACH_MCP_TOKEN",
    "ORION_SESSION_SIGNING_SECRET",
)


def _load_provider_secret() -> None:
    secret_arn = os.getenv("ORION_PROVIDER_SECRET_ARN", "").strip()
    if not secret_arn:
        raise RuntimeError("ORION_PROVIDER_SECRET_ARN is required for the Lambda runtime")

    try:
        response: dict[str, Any] = boto3.client(
            "secretsmanager",
            region_name=os.getenv("AWS_REGION", "us-east-1"),
        ).get_secret_value(SecretId=secret_arn)
        raw_secret = response.get("SecretString")
        values = json.loads(raw_secret) if isinstance(raw_secret, str) else None
    except Exception as error:
        raise RuntimeError("Orion provider secret could not be loaded") from error

    if not isinstance(values, dict):
        raise RuntimeError("Orion provider secret must be a JSON object")

    configured_provider = os.getenv(
        "ORION_INFERENCE_PROVIDER",
        os.getenv("INFERENCE_PROVIDER", ""),
    ).strip().lower()
    secret_fields = _BASE_SECRET_FIELDS + (("OPENROUTER_API_KEY",) if configured_provider == "openrouter" else ())

    missing = [
        field
        for field in secret_fields
        if not isinstance(values.get(field), str) or not values[field].strip()
    ]
    if missing:
        raise RuntimeError(f"Orion provider secret is missing: {', '.join(missing)}")

    for field in secret_fields:
        os.environ[field] = values[field]

    if configured_provider == "openrouter":
        # Keep the provider key server-side while satisfying the shared model
        # gateway's internal key alias. Preserve the explicit OpenRouter label
        # for runtime disclosure and trace metadata.
        os.environ["MODEL_API_KEY"] = values["OPENROUTER_API_KEY"]


_load_provider_secret()

from orion_backend.main import app  # noqa: E402, I001


_asgi_handler = Mangum(app, lifespan="off")


def _ensure_event_loop() -> None:
    """Restore Mangum's sync-Lambda event-loop contract after worker calls.

    The application has a synchronous boundary around a few provider clients
    and uses ``asyncio.run`` for those calls. ``asyncio.run`` closes the loop it
    creates. A warm Lambda execution environment can then receive a normal
    HTTP event with no current loop, while Mangum expects one during adapter
    construction. Recreate only the thread-local loop when the worker has
    closed it; this does not keep a background loop or change request
    concurrency.
    """

    try:
        asyncio.get_event_loop()
    except RuntimeError:
        asyncio.set_event_loop(asyncio.new_event_loop())


def handler(event: dict[str, Any], context: Any) -> Any:
    """Serve HTTP requests and durable worker deliveries in one Lambda."""

    if isinstance(event, dict) and event.get("orionEventType") == "evaluate-teach-back":
        job_id = event.get("jobId")
        if not isinstance(job_id, str) or not job_id:
            raise RuntimeError("bounded-agent worker event is missing jobId")
        app.state.orion_service.process_evaluation_job(job_id)
        return {"status": "completed", "jobId": job_id}
    _ensure_event_loop()
    return _asgi_handler(event, context)
