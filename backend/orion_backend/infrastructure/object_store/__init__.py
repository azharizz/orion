"""Versioned object-store adapters."""

from .boto3_store import LocalStackObjectStore, S3ObjectStore
from .factory import build_object_store
from .mock_store import MockObjectStore

__all__ = ["LocalStackObjectStore", "MockObjectStore", "S3ObjectStore", "build_object_store"]
