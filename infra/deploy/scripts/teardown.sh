#!/usr/bin/env bash
set -euo pipefail

AWS_PROFILE="${AWS_PROFILE:-admin-azhar-freetrial}"
AWS_REGION="${AWS_REGION:-us-east-1}"
: "${ORION_STACK_NAME:?Set ORION_STACK_NAME to the CloudFormation stack name.}"

if [[ "${ORION_CONFIRM_TEARDOWN:-}" != "I_UNDERSTAND" ]]; then
  cat >&2 <<EOF
Refusing teardown without explicit confirmation.
The artifact bucket, deployment package bucket, and log group are retained by
CloudFormation. Their versioned objects are not deleted by this script.

ORION_CONFIRM_TEARDOWN=I_UNDERSTAND ORION_STACK_NAME='${ORION_STACK_NAME}' \
  bash infra/deploy/scripts/teardown.sh
EOF
  exit 2
fi

command -v aws >/dev/null || { echo "aws CLI is required." >&2; exit 1; }
aws sts get-caller-identity --profile "${AWS_PROFILE}" --region "${AWS_REGION}" >/dev/null

MAIN_STACK="${ORION_STACK_NAME}"
BOOTSTRAP_STACK="${ORION_STACK_NAME}-bootstrap"

if aws cloudformation describe-stacks --stack-name "${MAIN_STACK}" --profile "${AWS_PROFILE}" --region "${AWS_REGION}" >/dev/null 2>&1; then
  aws cloudformation delete-stack --stack-name "${MAIN_STACK}" --profile "${AWS_PROFILE}" --region "${AWS_REGION}"
  aws cloudformation wait stack-delete-complete --stack-name "${MAIN_STACK}" --profile "${AWS_PROFILE}" --region "${AWS_REGION}"
fi

if aws cloudformation describe-stacks --stack-name "${BOOTSTRAP_STACK}" --profile "${AWS_PROFILE}" --region "${AWS_REGION}" >/dev/null 2>&1; then
  aws cloudformation delete-stack --stack-name "${BOOTSTRAP_STACK}" --profile "${AWS_PROFILE}" --region "${AWS_REGION}"
  aws cloudformation wait stack-delete-complete --stack-name "${BOOTSTRAP_STACK}" --profile "${AWS_PROFILE}" --region "${AWS_REGION}"
fi

echo "Stack deletion requested/completed; retained versioned buckets and objects require a separate deliberate cleanup."
