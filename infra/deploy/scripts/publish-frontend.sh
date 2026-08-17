#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_DIR="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd -- "${DEPLOY_DIR}/../.." && pwd)"
AWS_PROFILE="${AWS_PROFILE:-admin-azhar-freetrial}"
AWS_REGION="${AWS_REGION:-us-east-1}"

: "${ORION_STACK_NAME:?Set ORION_STACK_NAME to the deployed CloudFormation stack name.}"
cd "${REPO_ROOT}"
test -d .git || { echo "Not a Git repository: ${REPO_ROOT}" >&2; exit 1; }
git rev-parse --show-toplevel | grep -Fx "${REPO_ROOT}" >/dev/null || {
  echo "Repository root mismatch; refusing frontend publish outside Orion checkout." >&2
  exit 1
}
rg -qi --glob '!node_modules/**' --glob '!.git/**' 'Orion' . || {
  echo "Orion identity marker not found; refusing frontend publish." >&2
  exit 1
}
command -v aws >/dev/null || { echo "aws CLI is required." >&2; exit 1; }
command -v npm >/dev/null || { echo "npm is required to build the frontend." >&2; exit 1; }

STACK_ARGS=(--stack-name "${ORION_STACK_NAME}" --profile "${AWS_PROFILE}" --region "${AWS_REGION}")
FRONTEND_BUCKET="$(aws cloudformation describe-stacks "${STACK_ARGS[@]}" --query 'Stacks[0].Outputs[?OutputKey==`FrontendBucketName`].OutputValue' --output text)"
API_ENDPOINT="$(aws cloudformation describe-stacks "${STACK_ARGS[@]}" --query 'Stacks[0].Outputs[?OutputKey==`HttpApiEndpoint`].OutputValue' --output text)"
DISTRIBUTION_ID="$(aws cloudformation describe-stacks "${STACK_ARGS[@]}" --query 'Stacks[0].Outputs[?OutputKey==`CloudFrontDistributionId`].OutputValue' --output text)"

test -n "${FRONTEND_BUCKET}" && [[ "${FRONTEND_BUCKET}" != "None" ]] || { echo "Frontend bucket output is missing." >&2; exit 1; }
test -n "${API_ENDPOINT}" && [[ "${API_ENDPOINT}" != "None" ]] || { echo "HTTP API output is missing." >&2; exit 1; }
test -n "${DISTRIBUTION_ID}" && [[ "${DISTRIBUTION_ID}" != "None" ]] || { echo "CloudFront output is missing." >&2; exit 1; }

VITE_ORION_MODE=live \
VITE_ORION_API_BASE_URL="${ORION_API_BASE_URL:-${API_ENDPOINT}}" \
npm run build

bash "${REPO_ROOT}/scripts/build-docs.sh"

aws s3 sync "${REPO_ROOT}/dist" "s3://${FRONTEND_BUCKET}" \
  --profile "${AWS_PROFILE}" \
  --region "${AWS_REGION}" \
  --exact-timestamps

aws cloudfront create-invalidation \
  --distribution-id "${DISTRIBUTION_ID}" \
  --paths '/*' \
  --profile "${AWS_PROFILE}" \
  --region "${AWS_REGION}" >/dev/null

echo "Published frontend to s3://${FRONTEND_BUCKET} and invalidated CloudFront ${DISTRIBUTION_ID}."
