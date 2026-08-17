#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_DIR="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd -- "${DEPLOY_DIR}/../.." && pwd)"
OUTPUT_PATH="${REPO_ROOT}/.aws-build/orion-api.zip"
IMAGE_TAG="orion-lambda-packager:local"
DRY_RUN=false
LAMBDA_ARCHITECTURE="${ORION_LAMBDA_ARCHITECTURE:-arm64}"
USE_UV_FALLBACK="${ORION_USE_UV_FALLBACK:-false}"
COCKROACH_CA_CERT_URL="${ORION_COCKROACH_CA_CERT_URL:-}"

usage() {
  cat <<'EOF'
Usage: bash infra/deploy/scripts/package-lambda.sh [--dry-run] [--uv-fallback] [--output PATH]

Builds the Lambda zip inside the pinned AWS Lambda Python 3.11 base image.
When Docker is unavailable, --uv-arm64 (or the selected architecture) provides
a reproducible fallback using uv's manylinux wheel resolution. The package is
written outside tracked source files. --dry-run only checks inputs.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=true; shift ;;
    --uv-fallback|--uv-arm64) USE_UV_FALLBACK=true; shift ;;
    --output) OUTPUT_PATH="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

cd "${REPO_ROOT}"
test -d .git || { echo "Not a Git repository: ${REPO_ROOT}" >&2; exit 1; }
git rev-parse --show-toplevel | grep -Fx "${REPO_ROOT}" >/dev/null || {
  echo "Repository root mismatch; refusing to package outside Orion checkout." >&2
  exit 1
}
test -f "${DEPLOY_DIR}/lambda/Dockerfile" || { echo "Missing Lambda Dockerfile." >&2; exit 1; }
case "${LAMBDA_ARCHITECTURE}" in
  x86_64)
    DOCKER_PLATFORM="linux/amd64"
    UV_PLATFORM="x86_64-manylinux2014"
    ;;
  arm64)
    DOCKER_PLATFORM="linux/arm64"
    UV_PLATFORM="aarch64-manylinux2014"
    ;;
  *) echo "ORION_LAMBDA_ARCHITECTURE must be x86_64 or arm64." >&2; exit 2 ;;
esac

PACKAGE_MODE="docker"
if [[ "${USE_UV_FALLBACK}" == "true" ]]; then
  PACKAGE_MODE="uv-fallback"
elif ! command -v docker >/dev/null || ! docker info >/dev/null 2>&1; then
  PACKAGE_MODE="uv-fallback"
  echo "Docker is unavailable; selecting the ${LAMBDA_ARCHITECTURE} uv packaging fallback." >&2
fi

if [[ "${PACKAGE_MODE}" == "uv-fallback" ]]; then
  command -v uv >/dev/null || { echo "uv is required for the arm64 fallback." >&2; exit 1; }
  command -v python3 >/dev/null || { echo "python3 is required to assemble the arm64 fallback zip." >&2; exit 1; }
fi

if [[ "${DRY_RUN}" == "true" ]]; then
  echo "Packaging inputs are present (${PACKAGE_MODE}); no build or file write requested."
  exit 0
fi

mkdir -p "$(dirname -- "${OUTPUT_PATH}")"
if [[ "${PACKAGE_MODE}" == "docker" ]]; then
  docker build --platform "${DOCKER_PLATFORM}" --file "${DEPLOY_DIR}/lambda/Dockerfile" --tag "${IMAGE_TAG}" "${REPO_ROOT}"
  CONTAINER_ID="$(docker create "${IMAGE_TAG}")"
  cleanup() {
    docker rm "${CONTAINER_ID}" >/dev/null 2>&1 || true
  }
  trap cleanup EXIT
  docker cp "${CONTAINER_ID}:/asset/orion-api.zip" "${OUTPUT_PATH}"
else
  STAGING_DIR="$(mktemp -d "${TMPDIR:-/tmp}/orion-lambda.XXXXXX")"
  cleanup_uv() {
    rm -rf "${STAGING_DIR}"
  }
  trap cleanup_uv EXIT
  REQUIREMENTS_FILE="${STAGING_DIR}/requirements.txt"
  uv export \
    --project "${REPO_ROOT}/backend" \
    --extra live \
    --no-dev \
    --no-emit-project \
    --format requirements-txt \
    --quiet \
    --output-file "${REQUIREMENTS_FILE}"
  uv pip install \
    --target "${STAGING_DIR}" \
    --python-version 3.11 \
    --python-platform "${UV_PLATFORM}" \
    --only-binary=:all: \
    --no-cache \
    --quiet \
    --requirement "${REQUIREMENTS_FILE}" \
    "mangum>=0.17,<1"
  cp -R "${REPO_ROOT}/backend/orion_backend" "${STAGING_DIR}/orion_backend"
  cp "${DEPLOY_DIR}/lambda/handler.py" "${STAGING_DIR}/handler.py"
  python3 - "${STAGING_DIR}" "${OUTPUT_PATH}" <<'PY'
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile
import sys

root = Path(sys.argv[1])
archive = Path(sys.argv[2])
with ZipFile(archive, "w", compression=ZIP_DEFLATED) as target:
    for path in sorted(root.rglob("*")):
        if path.is_file() and "__pycache__" not in path.parts:
            target.write(path, path.relative_to(root))
PY
fi

if [[ -n "${COCKROACH_CA_CERT_URL}" ]]; then
  case "${COCKROACH_CA_CERT_URL}" in
    https://*) ;;
    *) echo "ORION_COCKROACH_CA_CERT_URL must use https://." >&2; exit 2 ;;
  esac
  CA_CERT_PATH="$(mktemp "${TMPDIR:-/tmp}/orion-cockroach-ca.XXXXXX")"
  curl --fail --silent --show-error --location "${COCKROACH_CA_CERT_URL}" --output "${CA_CERT_PATH}"
  grep -q '^-----BEGIN CERTIFICATE-----$' "${CA_CERT_PATH}" || {
    echo "Cockroach CA endpoint did not return a PEM certificate." >&2
    exit 1
  }
  python3 - "${CA_CERT_PATH}" "${OUTPUT_PATH}" <<'PY'
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile
import sys

certificate = Path(sys.argv[1])
archive = Path(sys.argv[2])
with ZipFile(archive, "a", compression=ZIP_DEFLATED) as target:
    target.write(certificate, "cockroach-root.crt")
PY
  rm -f "${CA_CERT_PATH}"
fi

test -s "${OUTPUT_PATH}" || { echo "Lambda package is empty: ${OUTPUT_PATH}" >&2; exit 1; }
echo "${OUTPUT_PATH}"
