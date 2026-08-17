from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from orion_backend.config import Settings
from orion_backend.main import create_app


@pytest.fixture
def client() -> TestClient:
    settings = Settings(enable_mock_data=True, object_store_provider="mock")
    return TestClient(create_app(settings=settings))
