#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_DIR="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd -- "${DEPLOY_DIR}/../.." && pwd)"
AWS_PROFILE="${AWS_PROFILE:-admin-azhar-freetrial}"
AWS_REGION="${AWS_REGION:-us-east-1}"
SKIP_DOCKER=false

usage() {
  cat <<'EOF'
Usage: bash infra/deploy/scripts/validate.sh [--skip-docker]

Runs read-only repository, AWS CloudFormation, and optional Docker checks.
It never creates, updates, or deletes AWS resources.
EOF
}

for argument in "$@"; do
  case "$argument" in
    --skip-docker) SKIP_DOCKER=true ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: ${argument}" >&2; usage >&2; exit 2 ;;
  esac
done

cd "${REPO_ROOT}"
test -d .git || { echo "Not a Git repository: ${REPO_ROOT}" >&2; exit 1; }
git rev-parse --show-toplevel | grep -Fx "${REPO_ROOT}" >/dev/null || {
  echo "Repository root mismatch; refusing to validate outside Orion checkout." >&2
  exit 1
}
rg -qi --glob '!node_modules/**' --glob '!.git/**' 'Orion' . || {
  echo "Orion identity marker not found; refusing to validate this checkout." >&2
  exit 1
}

command -v aws >/dev/null || { echo "aws CLI is required." >&2; exit 1; }
aws sts get-caller-identity --profile "${AWS_PROFILE}" --region "${AWS_REGION}" >/dev/null
for template in bootstrap.yaml template.yaml; do
  aws cloudformation validate-template \
    --template-body "file://${DEPLOY_DIR}/${template}" \
    --profile "${AWS_PROFILE}" \
    --region "${AWS_REGION}" >/dev/null
  echo "CloudFormation validation passed: ${template}"
done

rg -n -U 's3:DeleteObject\n\s+- s3:DeleteObjectVersion' "${DEPLOY_DIR}/template.yaml" >/dev/null || {
  echo "Versioned artifact deletion permission is missing from the Lambda role." >&2
  exit 1
}

if [[ "${SKIP_DOCKER}" == "false" ]]; then
  if command -v docker >/dev/null; then
    docker build --check --file "${DEPLOY_DIR}/lambda/Dockerfile" "${REPO_ROOT}"
  else
    echo "Docker not installed; skipped Dockerfile syntax check." >&2
  fi
else
  echo "Skipped Dockerfile check by request."
fi

if rg -n --hidden --glob '!*.example.json' --glob '!*.md' \
  'AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|-----BEGIN [A-Z ]+ PRIVATE KEY-----' \
  "${DEPLOY_DIR}"; then
  echo "Credential-shaped text found under infra/deploy; refusing validation." >&2
  exit 1
fi

echo "Orion AWS infrastructure checks passed without changing AWS resources."
