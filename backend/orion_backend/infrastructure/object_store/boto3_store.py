"""Boto3-backed LocalStack and Amazon S3 object stores."""

from __future__ import annotations

import hashlib
from typing import Any

from ...errors import (
    AdapterValidationError,
    ConfigurationError,
    InfrastructureError,
    InfrastructureUnavailableError,
)
from ...ports import ObjectPayload, StoredObject


class Boto3ObjectStore:
    """Common implementation; the provider-specific subclasses only set endpoint policy."""

    def __init__(
        self,
        *,
        bucket: str,
        region: str,
        endpoint_url: str | None,
        access_key_id: str | None,
        secret_access_key: str | None,
        force_path_style: bool,
    ) -> None:
        if not bucket:
            raise ConfigurationError("object-store bucket is required")
        self._bucket = bucket
        self._region = region
        self._endpoint_url = endpoint_url
        self._access_key_id = access_key_id
        self._secret_access_key = secret_access_key
        self._force_path_style = force_path_style
        self._client: Any | None = None

    def _get_client(self) -> Any:
        if self._client is not None:
            return self._client
        try:
            import boto3
            from botocore.config import Config
        except ImportError as exc:  # pragma: no cover - dependency smoke test
            raise InfrastructureUnavailableError(
                "boto3 is not installed; install the backend runtime dependencies"
            ) from exc
        if bool(self._access_key_id) != bool(self._secret_access_key):
            raise ConfigurationError(
                "S3 access key and secret key must be provided together"
            )
        addressing_style = "path" if self._force_path_style else "auto"
        client_args: dict[str, Any] = {
            "region_name": self._region,
            "endpoint_url": self._endpoint_url,
            "config": Config(
                signature_version="s3v4",
                s3={"addressing_style": addressing_style},
            ),
        }
        if self._access_key_id and self._secret_access_key:
            client_args.update(
                {
                    "aws_access_key_id": self._access_key_id,
                    "aws_secret_access_key": self._secret_access_key,
                }
            )
        # With no explicit keys boto3 resolves the Lambda execution role and
        # its default credential providers. LocalStack supplies explicit test
        # credentials through its dedicated adapter instead.
        self._client = boto3.client("s3", **client_args)
        return self._client

    def ensure_bucket(self) -> None:
        """Explicitly create and version the bucket; never called by an upload implicitly."""

        client = self._get_client()
        try:
            client.head_bucket(Bucket=self._bucket)
        except Exception as error:
            if not _is_missing_bucket(error):
                _raise_s3_error("check bucket", error)
            create_args: dict[str, Any] = {"Bucket": self._bucket}
            if self._region != "us-east-1":
                create_args["CreateBucketConfiguration"] = {"LocationConstraint": self._region}
            try:
                client.create_bucket(**create_args)
            except Exception as create_error:
                _raise_s3_error("create bucket", create_error)
        try:
            client.put_bucket_versioning(
                Bucket=self._bucket,
                VersioningConfiguration={"Status": "Enabled"},
            )
        except Exception as error:
            _raise_s3_error("enable bucket versioning", error)

    @staticmethod
    def _object_from_response(
        key: str, response: dict[str, Any], body: bytes | None
    ) -> StoredObject:
        metadata = {str(k): str(v) for k, v in response.get("Metadata", {}).items()}
        checksum = metadata.get("sha256") or str(response.get("ChecksumSHA256") or "")
        if not checksum and body is not None:
            checksum = hashlib.sha256(body).hexdigest()
        body_size = len(body) if body is not None else 0
        return StoredObject(
            key=key,
            version_id=str(response.get("VersionId") or "null"),
            checksum_sha256=checksum,
            content_type=str(response.get("ContentType") or "application/octet-stream"),
            size_bytes=int(response.get("ContentLength", body_size)),
            metadata=metadata,
        )

    def put_artifact(
        self,
        key: str,
        body: bytes,
        *,
        content_type: str = "application/octet-stream",
        metadata: dict[str, str] | None = None,
    ) -> StoredObject:
        if not key or key.startswith("/"):
            raise AdapterValidationError("artifact key must be non-empty and relative")
        if not isinstance(body, bytes):
            raise AdapterValidationError("artifact body must be bytes")
        checksum = hashlib.sha256(body).hexdigest()
        object_metadata = dict(metadata or {})
        object_metadata["sha256"] = checksum
        try:
            response = self._get_client().put_object(
                Bucket=self._bucket,
                Key=key,
                Body=body,
                ContentType=content_type,
                Metadata=object_metadata,
            )
        except Exception as error:
            _raise_s3_error("put artifact", error)
        return StoredObject(
            key=key,
            version_id=str(response.get("VersionId") or "null"),
            checksum_sha256=checksum,
            content_type=content_type,
            size_bytes=len(body),
            metadata=object_metadata,
        )

    def head_artifact(self, key: str, *, version_id: str | None = None) -> StoredObject:
        params: dict[str, str] = {"Bucket": self._bucket, "Key": key}
        if version_id:
            params["VersionId"] = version_id
        try:
            response = self._get_client().head_object(**params)
        except Exception as error:
            _raise_s3_error("read artifact metadata", error)
        return self._object_from_response(key, response, None)

    def get_artifact(self, key: str, *, version_id: str | None = None) -> ObjectPayload:
        params: dict[str, str] = {"Bucket": self._bucket, "Key": key}
        if version_id:
            params["VersionId"] = version_id
        try:
            response = self._get_client().get_object(**params)
            body = response["Body"].read()
        except Exception as error:
            _raise_s3_error("read artifact", error)
        return ObjectPayload(object=self._object_from_response(key, response, body), body=body)

    def delete_artifact(self, key: str, *, version_id: str) -> None:
        if not version_id or version_id == "null":
            raise InfrastructureUnavailableError("version-aware artifact deletion requires a real version id")
        try:
            self._get_client().delete_object(Bucket=self._bucket, Key=key, VersionId=version_id)
        except Exception as error:
            # A retry after a partial reset can legitimately target a version
            # deleted by the previous attempt. Treat that terminal state as
            # success so the relational transaction can complete idempotently.
            if _is_missing_version(error):
                return
            _raise_s3_error("delete artifact version", error)

    def create_download_url(
        self, key: str, *, version_id: str | None = None, expires_seconds: int = 300
    ) -> str:
        if expires_seconds <= 0 or expires_seconds > 86_400:
            raise AdapterValidationError("download URL expiry must be between 1 and 86400 seconds")
        params: dict[str, str] = {"Bucket": self._bucket, "Key": key}
        if version_id:
            params["VersionId"] = version_id
        try:
            return str(
                self._get_client().generate_presigned_url(
                    "get_object", Params=params, ExpiresIn=expires_seconds
                )
            )
        except Exception as error:
            _raise_s3_error("create artifact download URL", error)


class LocalStackObjectStore(Boto3ObjectStore):
    """S3-compatible adapter with the only permitted default URL: localhost LocalStack."""

    def __init__(
        self,
        *,
        bucket: str = "orion-local",
        region: str = "ap-southeast-1",
        endpoint_url: str = "http://localhost:4566",
        access_key_id: str = "test",
        secret_access_key: str = "test",
        force_path_style: bool = True,
    ) -> None:
        super().__init__(
            bucket=bucket,
            region=region,
            endpoint_url=endpoint_url,
            access_key_id=access_key_id,
            secret_access_key=secret_access_key,
            force_path_style=force_path_style,
        )


class S3ObjectStore(Boto3ObjectStore):
    """Amazon S3 adapter using IAM/default credentials by default.

    The application AWS path passes no static keys so Lambda uses its role.
    Optional key arguments remain for compatibility with direct adapter users;
    LocalStack is the only built-in path that supplies static test keys.
    """

    def __init__(
        self,
        *,
        bucket: str,
        region: str,
        access_key_id: str | None = None,
        secret_access_key: str | None = None,
        endpoint_url: str | None = None,
        force_path_style: bool = False,
    ) -> None:
        super().__init__(
            bucket=bucket,
            region=region,
            endpoint_url=endpoint_url,
            access_key_id=access_key_id,
            secret_access_key=secret_access_key,
            force_path_style=force_path_style,
        )

    def ensure_bucket(self) -> None:
        """Validate the IaC-managed bucket without mutating its configuration."""

        try:
            self._get_client().head_bucket(Bucket=self._bucket)
        except Exception as error:
            _raise_s3_error("check artifact bucket", error)


def _is_missing_bucket(error: BaseException) -> bool:
    response = getattr(error, "response", None)
    if not isinstance(response, dict):
        return False
    code = str(response.get("Error", {}).get("Code", ""))
    status = response.get("ResponseMetadata", {}).get("HTTPStatusCode")
    return code in {"404", "NoSuchBucket", "NotFound"} or status == 404


def _is_missing_version(error: BaseException) -> bool:
    response = getattr(error, "response", None)
    if not isinstance(response, dict):
        return False
    code = str(response.get("Error", {}).get("Code", ""))
    return code == "NoSuchVersion"


def _raise_s3_error(operation: str, error: BaseException) -> None:
    if isinstance(error, InfrastructureError):
        raise error
    response = getattr(error, "response", None)
    response = response if isinstance(response, dict) else {}
    code = str(response.get("Error", {}).get("Code", ""))
    status = response.get("ResponseMetadata", {}).get("HTTPStatusCode")
    if code in {
        "AccessDenied",
        "AllAccessDisabled",
        "InvalidAccessKeyId",
        "SignatureDoesNotMatch",
        "ExpiredToken",
    } or status == 403:
        raise InfrastructureUnavailableError(f"S3 denied {operation} for the configured artifact bucket") from error
    if _is_missing_bucket(error) or code in {"NoSuchKey", "InvalidObjectState"}:
        raise InfrastructureUnavailableError(f"S3 could not find the artifact during {operation}") from error
    raise InfrastructureUnavailableError(f"S3 {operation} failed") from error
