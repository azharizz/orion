from __future__ import annotations

import os

import pytest

from orion_backend.infrastructure.bedrock import BedrockMantleGateway


def bedrock_adapter() -> BedrockMantleGateway:
    return BedrockMantleGateway(
        region=os.getenv("BEDROCK_REGION", "us-east-1"),
        aws_profile=os.getenv("AWS_PROFILE") or None,
    )


def test_live_luna_mantle_probe() -> None:
    if os.getenv("RUN_ORION_BEDROCK") != "1":
        pytest.skip("set RUN_ORION_BEDROCK=1 to enable Bedrock integration probes")

    adapter = bedrock_adapter()
    response = adapter.chat_json(
        system="Return JSON only. Do not add markdown.",
        user='Return exactly {"probe":"ok"}.',
    )

    assert response == {"probe": "ok"}


def test_live_titan_embedding_probe() -> None:
    if os.getenv("RUN_ORION_BEDROCK") != "1":
        pytest.skip("set RUN_ORION_BEDROCK=1 to enable Bedrock integration probes")

    adapter = bedrock_adapter()
    vector = adapter.embed("Orion Bedrock integration probe")

    assert len(vector) == 1024
