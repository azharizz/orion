"""Durable dispatch boundary for live bounded-agent jobs."""

from __future__ import annotations

import json
from typing import Protocol


class EvaluationDispatcher(Protocol):
    """Dispatch an already-committed teach-back or map proposal job."""

    def enqueue(self, job_id: str) -> None: ...


class UnavailableEvaluationDispatcher:
    """Explicit failure for live runtimes without a worker target."""

    def __init__(self, message: str) -> None:
        self._message = message

    def enqueue(self, job_id: str) -> None:
        del job_id
        raise RuntimeError(self._message)


class LambdaEvaluationDispatcher:
    """Invoke the same Lambda asynchronously with a tiny durable job event."""

    def __init__(self, function_name: str, *, region: str | None = None) -> None:
        if not function_name.strip():
            raise ValueError("evaluation worker Lambda name is required")
        try:
            import boto3
        except ImportError as error:  # pragma: no cover - live package only
            raise RuntimeError("boto3 is required for live evaluation dispatch") from error
        self._function_name = function_name
        self._client = boto3.client("lambda", region_name=region)

    def enqueue(self, job_id: str) -> None:
        response = self._client.invoke(
            FunctionName=self._function_name,
            InvocationType="Event",
            Payload=json.dumps(
                {"orionEventType": "evaluate-teach-back", "jobId": job_id}
            ).encode("utf-8"),
        )
        if int(response.get("StatusCode", 0)) != 202:
            raise RuntimeError("evaluation worker invocation was not accepted")
