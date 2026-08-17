#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_DIR="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd -- "${DEPLOY_DIR}/../.." && pwd)"
AWS_PROFILE="${AWS_PROFILE:-admin-azhar-freetrial}"
AWS_REGION="${AWS_REGION:-us-east-1}"
DRY_RUN=false
INFERENCE_PROVIDER="${ORION_INFERENCE_PROVIDER:-openrouter}"
OPENROUTER_MODEL_BASE_URL="${ORION_OPENROUTER_MODEL_BASE_URL:-https://openrouter.ai/api/v1}"
OPENROUTER_MODEL_NAME="${ORION_OPENROUTER_MODEL_NAME:-deepseek/deepseek-v4-flash-0731}"
OPENROUTER_FALLBACK_MODEL="${ORION_OPENROUTER_FALLBACK_MODEL:-qwen/qwen3.7-flash}"
OPENROUTER_EMBEDDING_BASE_URL="${ORION_OPENROUTER_EMBEDDING_BASE_URL:-https://openrouter.ai/api/v1}"
OPENROUTER_EMBEDDING_MODEL="${ORION_OPENROUTER_EMBEDDING_MODEL:-openai/text-embedding-3-small}"
OPENROUTER_EMBEDDING_DIMENSIONS="${ORION_OPENROUTER_EMBEDDING_DIMENSIONS:-1024}"
PROVIDER_TIMEOUT_SECONDS="${ORION_PROVIDER_TIMEOUT_SECONDS:-30}"
FALLBACK_TIMEOUT_SECONDS="${ORION_FALLBACK_TIMEOUT_SECONDS:-20}"
MCP_TIMEOUT_SECONDS="${ORION_MCP_TIMEOUT_SECONDS:-8}"
EVALUATION_JOB_TIMEOUT_SECONDS="${ORION_EVALUATION_JOB_TIMEOUT_SECONDS:-60}"
LAMBDA_ARCHITECTURE="${ORION_LAMBDA_ARCHITECTURE:-x86_64}"

usage() {
  cat <<'EOF'
Usage: ORION_STACK_NAME=... ORION_PROVIDER_SECRET_ARN=... \
       ORION_CORS_ALLOWED_ORIGINS=... \
       bash infra/deploy/scripts/deploy.sh [--dry-run]

The real deployment creates/updates a bootstrap package bucket, builds the
FastAPI Lambda zip with Docker, uploads one versioned object, and deploys the
main plain CloudFormation stack. --dry-run only validates inputs and prints
the planned stack parameters.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

: "${ORION_STACK_NAME:?Set ORION_STACK_NAME to the CloudFormation stack name.}"
: "${ORION_PROVIDER_SECRET_ARN:?Set ORION_PROVIDER_SECRET_ARN to an existing Secrets Manager ARN.}"
: "${ORION_CORS_ALLOWED_ORIGINS:?Set ORION_CORS_ALLOWED_ORIGINS to explicit browser origins.}"

case "${INFERENCE_PROVIDER}" in
  openrouter) ;;
  *)
    echo "ORION_INFERENCE_PROVIDER must be openrouter. Bedrock/Luna is obsolete and disabled for production deployment." >&2
    exit 2
    ;;
esac

if ! [[ "${PROVIDER_TIMEOUT_SECONDS}" =~ ^[0-9]+$ ]] || (( PROVIDER_TIMEOUT_SECONDS < 1 || PROVIDER_TIMEOUT_SECONDS > 60 )); then
  echo "ORION_PROVIDER_TIMEOUT_SECONDS must be an integer from 1 through 60." >&2
  exit 2
fi
if ! [[ "${FALLBACK_TIMEOUT_SECONDS}" =~ ^[0-9]+$ ]] || (( FALLBACK_TIMEOUT_SECONDS < 1 || FALLBACK_TIMEOUT_SECONDS > 60 )); then
  echo "ORION_FALLBACK_TIMEOUT_SECONDS must be an integer from 1 through 60." >&2
  exit 2
fi
if ! [[ "${MCP_TIMEOUT_SECONDS}" =~ ^[0-9]+$ ]] || (( MCP_TIMEOUT_SECONDS < 1 || MCP_TIMEOUT_SECONDS > 15 )); then
  echo "ORION_MCP_TIMEOUT_SECONDS must be an integer from 1 through 15." >&2
  exit 2
fi
if ! [[ "${EVALUATION_JOB_TIMEOUT_SECONDS}" =~ ^[0-9]+$ ]] || (( EVALUATION_JOB_TIMEOUT_SECONDS < 5 || EVALUATION_JOB_TIMEOUT_SECONDS > 60 )); then
  echo "ORION_EVALUATION_JOB_TIMEOUT_SECONDS must be an integer from 5 through 60." >&2
  exit 2
fi

if [[ "${ORION_CORS_ALLOWED_ORIGINS}" == *"*"* ]]; then
  echo "Wildcard CORS is not accepted by the production deployment script." >&2
  exit 2
fi
if [[ "${ORION_ENVIRONMENT_NAME:-production}" == "production" && "${ORION_CORS_ALLOWED_ORIGINS}" != *"https://"* ]]; then
  echo "Production CORS must include at least one explicit HTTPS frontend origin." >&2
  exit 2
fi
if [[ "${AWS_REGION}" != "us-east-1" ]]; then
  echo "This deployment slice is pinned to us-east-1; set AWS_REGION=us-east-1." >&2
  exit 2
fi

cd "${REPO_ROOT}"
test -d .git || { echo "Not a Git repository: ${REPO_ROOT}" >&2; exit 1; }
git rev-parse --show-toplevel | grep -Fx "${REPO_ROOT}" >/dev/null || {
  echo "Repository root mismatch; refusing deployment outside Orion checkout." >&2
  exit 1
}
rg -qi --glob '!node_modules/**' --glob '!.git/**' 'Orion' . || {
  echo "Orion identity marker not found; refusing deployment." >&2
  exit 1
}

command -v aws >/dev/null || { echo "aws CLI is required." >&2; exit 1; }

aws sts get-caller-identity --profile "${AWS_PROFILE}" --region "${AWS_REGION}" >/dev/null
for template in bootstrap.yaml template.yaml; do
  aws cloudformation validate-template \
    --template-body "file://${DEPLOY_DIR}/${template}" \
    --profile "${AWS_PROFILE}" \
    --region "${AWS_REGION}" >/dev/null
done
aws secretsmanager describe-secret \
  --secret-id "${ORION_PROVIDER_SECRET_ARN}" \
  --profile "${AWS_PROFILE}" \
  --region "${AWS_REGION}" >/dev/null

if [[ "${DRY_RUN}" == "true" ]]; then
  cat <<EOF
Dry run only; no package build, S3 upload, or CloudFormation mutation will occur.
bootstrap stack: ${ORION_STACK_NAME}-bootstrap
main stack:      ${ORION_STACK_NAME}
region:          ${AWS_REGION}
profile:         ${AWS_PROFILE}
provider secret: ${ORION_PROVIDER_SECRET_ARN}
inference provider: ${INFERENCE_PROVIDER}
OpenRouter base:   ${OPENROUTER_MODEL_BASE_URL}
OpenRouter model:  ${OPENROUTER_MODEL_NAME}
  OpenRouter fallback: ${OPENROUTER_FALLBACK_MODEL}
  OpenRouter embed:  ${OPENROUTER_EMBEDDING_MODEL} (${OPENROUTER_EMBEDDING_DIMENSIONS} dimensions)
  Provider timeout:  ${PROVIDER_TIMEOUT_SECONDS}s
  Fallback timeout:  ${FALLBACK_TIMEOUT_SECONDS}s
  MCP timeout:       ${MCP_TIMEOUT_SECONDS}s
  Evaluation lease:  ${EVALUATION_JOB_TIMEOUT_SECONDS}s
Bedrock model:     ${ORION_BEDROCK_MODEL_ID:-openai.gpt-5.6-luna} (future-only)
Titan model:       ${ORION_BEDROCK_EMBEDDING_MODEL_ID:-amazon.titan-embed-text-v2:0} (future-only)
EOF
  exit 0
fi

: "${ORION_COCKROACH_MCP_URL:?Set ORION_COCKROACH_MCP_URL for the live Managed MCP endpoint.}"
: "${ORION_COCKROACH_MCP_CLUSTER_ID:?Set ORION_COCKROACH_MCP_CLUSTER_ID for the live Cockroach cluster.}"
: "${ORION_COCKROACH_CA_CERT_URL:?Set ORION_COCKROACH_CA_CERT_URL to the Cockroach Cloud CA endpoint.}"

BOOTSTRAP_STACK_NAME="${ORION_STACK_NAME}-bootstrap"
BOOTSTRAP_PARAMETERS=(
  "ProjectName=${ORION_PROJECT_NAME:-Orion}"
  "EnvironmentName=${ORION_ENVIRONMENT_NAME:-production}"
)
if [[ -n "${ORION_DEPLOYMENT_BUCKET_NAME:-}" ]]; then
  BOOTSTRAP_PARAMETERS+=("DeploymentBucketName=${ORION_DEPLOYMENT_BUCKET_NAME}")
fi

aws cloudformation deploy \
  --template-file "${DEPLOY_DIR}/bootstrap.yaml" \
  --stack-name "${BOOTSTRAP_STACK_NAME}" \
  --region "${AWS_REGION}" \
  --profile "${AWS_PROFILE}" \
  --no-fail-on-empty-changeset \
  --parameter-overrides "${BOOTSTRAP_PARAMETERS[@]}"

CODE_BUCKET="$(aws cloudformation describe-stacks \
  --stack-name "${BOOTSTRAP_STACK_NAME}" \
  --query 'Stacks[0].Outputs[?OutputKey==`DeploymentBucketName`].OutputValue' \
  --output text \
  --region "${AWS_REGION}" \
  --profile "${AWS_PROFILE}")"
test -n "${CODE_BUCKET}" && [[ "${CODE_BUCKET}" != "None" ]] || {
  echo "Bootstrap stack did not return a deployment bucket." >&2
  exit 1
}

PACKAGE_PATH="${REPO_ROOT}/.aws-build/orion-api.zip"
ORION_COCKROACH_CA_CERT_URL="${ORION_COCKROACH_CA_CERT_URL}" \
ORION_LAMBDA_ARCHITECTURE="${LAMBDA_ARCHITECTURE}" \
  bash "${DEPLOY_DIR}/scripts/package-lambda.sh" --output "${PACKAGE_PATH}"
ZIP_SHA256_HEX="$(LC_ALL=C shasum -a 256 "${PACKAGE_PATH}" | awk '{print $1}')"
ZIP_SHA256_B64="$(openssl dgst -sha256 -binary "${PACKAGE_PATH}" | base64 | tr -d '\r\n')"
CODE_KEY="${ORION_LAMBDA_CODE_KEY:-lambda/${ORION_STACK_NAME}/orion-api.zip}"
# Use the high-level S3 transfer for the Lambda package so the AWS CLI can use
# multipart upload for the ~46 MB uv fallback bundle. A follow-up HEAD request
# records the version ID required by the immutable CloudFormation code location.
aws s3 cp "${PACKAGE_PATH}" "s3://${CODE_BUCKET}/${CODE_KEY}" \
  --sse AES256 \
  --metadata "sha256=${ZIP_SHA256_HEX}" \
  --region "${AWS_REGION}" \
  --profile "${AWS_PROFILE}" \
  --only-show-errors
CODE_VERSION="$(aws s3api head-object \
  --bucket "${CODE_BUCKET}" \
  --key "${CODE_KEY}" \
  --query VersionId \
  --output text \
  --region "${AWS_REGION}" \
  --profile "${AWS_PROFILE}")"
test -n "${CODE_VERSION}" && [[ "${CODE_VERSION}" != "None" ]] || {
  echo "Deployment package upload did not return an S3 VersionId." >&2
  exit 1
}

PARAMETERS=(
  "ProjectName=${ORION_PROJECT_NAME:-Orion}"
  "EnvironmentName=${ORION_ENVIRONMENT_NAME:-production}"
  "LambdaCodeBucket=${CODE_BUCKET}"
  "LambdaCodeKey=${CODE_KEY}"
  "LambdaCodeVersion=${CODE_VERSION}"
  "ProviderSecretArn=${ORION_PROVIDER_SECRET_ARN}"
  "CorsAllowedOrigins=${ORION_CORS_ALLOWED_ORIGINS}"
  "CockroachMcpUrl=${ORION_COCKROACH_MCP_URL}"
  "CockroachMcpClusterId=${ORION_COCKROACH_MCP_CLUSTER_ID}"
  "CockroachMcpDatabase=${ORION_COCKROACH_MCP_DATABASE:-orion}"
  "DatabaseSchema=${ORION_DATABASE_SCHEMA:-orion}"
  "BedrockRegion=${ORION_BEDROCK_REGION:-us-east-1}"
  "InferenceProvider=${INFERENCE_PROVIDER}"
  "BedrockModelId=${ORION_BEDROCK_MODEL_ID:-openai.gpt-5.6-luna}"
  "BedrockEmbeddingModelId=${ORION_BEDROCK_EMBEDDING_MODEL_ID:-amazon.titan-embed-text-v2:0}"
  "BedrockEmbeddingDimensions=${ORION_BEDROCK_EMBEDDING_DIMENSIONS:-1024}"
  "OpenRouterModelBaseUrl=${OPENROUTER_MODEL_BASE_URL}"
  "OpenRouterModelName=${OPENROUTER_MODEL_NAME}"
  "OpenRouterFallbackModel=${OPENROUTER_FALLBACK_MODEL}"
  "OpenRouterEmbeddingBaseUrl=${OPENROUTER_EMBEDDING_BASE_URL}"
  "OpenRouterEmbeddingModel=${OPENROUTER_EMBEDDING_MODEL}"
  "OpenRouterEmbeddingDimensions=${OPENROUTER_EMBEDDING_DIMENSIONS}"
  "ProviderTimeoutSeconds=${PROVIDER_TIMEOUT_SECONDS}"
  "FallbackTimeoutSeconds=${FALLBACK_TIMEOUT_SECONDS}"
  "McpTimeoutSeconds=${MCP_TIMEOUT_SECONDS}"
  "EvaluationJobTimeoutSeconds=${EVALUATION_JOB_TIMEOUT_SECONDS}"
)

append_if_set() {
  local parameter_name="$1"
  local variable_name="$2"
  if [[ -n "${!variable_name:-}" ]]; then
    PARAMETERS+=("${parameter_name}=${!variable_name}")
  fi
}

append_if_set FrontendBucketName ORION_FRONTEND_BUCKET_NAME
append_if_set ArtifactBucketName ORION_ARTIFACT_BUCKET_NAME
append_if_set SecretsKmsKeyArn ORION_SECRETS_KMS_KEY_ARN
append_if_set AcmCertificateArn ORION_ACM_CERTIFICATE_ARN
append_if_set CloudFrontAliases ORION_CLOUDFRONT_ALIASES
append_if_set ModelBaseUrl ORION_MODEL_BASE_URL
append_if_set EmbeddingBaseUrl ORION_EMBEDDING_BASE_URL
PARAMETERS+=("LambdaArchitecture=${LAMBDA_ARCHITECTURE}")
append_if_set LambdaMemorySize ORION_LAMBDA_MEMORY_SIZE
append_if_set LambdaTimeoutSeconds ORION_LAMBDA_TIMEOUT_SECONDS
append_if_set LogRetentionInDays ORION_LOG_RETENTION_IN_DAYS

aws cloudformation deploy \
  --template-file "${DEPLOY_DIR}/template.yaml" \
  --stack-name "${ORION_STACK_NAME}" \
  --region "${AWS_REGION}" \
  --profile "${AWS_PROFILE}" \
  --capabilities CAPABILITY_NAMED_IAM \
  --no-fail-on-empty-changeset \
  --parameter-overrides "${PARAMETERS[@]}"

echo "Deployment completed. Inspect non-secret outputs with:"
echo "  aws cloudformation describe-stacks --stack-name ${ORION_STACK_NAME} --profile ${AWS_PROFILE} --region ${AWS_REGION}"
