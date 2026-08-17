# Orion AWS deployment boundary

This directory owns AIR-280 and AIR-283 infrastructure. It does not change
Orion domain behavior, frontend components, or Linear tickets.

The deployment uses plain AWS CloudFormation and AWS CLI. SAM is not required.
Docker is preferred to package the existing FastAPI backend into a Lambda zip
using the AWS Lambda Python 3.11 base image. If Docker is unavailable, the
packager has a reproducible `uv` fallback for the selected Lambda architecture.

```text
CloudFront + Origin Access Control
        ↓ signed read-only requests
private versioned frontend S3 bucket

browser → API Gateway HTTP API → Python 3.11 Lambda/FastAPI
                                      ├─ private versioned artifact S3 bucket
                                      ├─ CockroachDB Cloud (secret URL)
                                      ├─ Managed MCP (secret token)
                                      ├─ OpenRouter chat (DeepSeek → bounded Qwen fallback)
                                      └─ OpenRouter embeddings (text-embedding-3-small)
```

Both application buckets block public access. The frontend is readable only
through CloudFront Origin Access Control. The artifact bucket is versioned,
encrypted with S3-managed server-side encryption, and retained when the main
stack is deleted. The main stack also creates a USD 20 monthly AWS Budgets
guardrail with 50/80/100% actual notifications, an 80% forecast notification,
and automatic denial of Orion Lambda's paid inference/transcription and
artifact-write actions after the budget threshold. The guardrail is not a
mathematical billing cap: AWS Budgets data is delayed, and CloudFront/API
Gateway/Lambda request charges cannot be retroactively cancelled.

The template also defaults to bounded request pressure: CloudFront
`PriceClass_100`, a one-request-per-second HTTP API rate, a two-request burst,
and cleanup of incomplete or noncurrent artifact versions. Optional Lambda
reserved concurrency is available when the account has concurrency headroom;
the current free-tier account has none, so it remains unreserved to avoid
disabling the API. Override these only when the deployment owner accepts the
cost impact.

## Provider and region boundary

The supported deployment region is `us-east-1` and the scripts use the AWS CLI
profile `admin-azhar-freetrial` by default. Override these with `AWS_REGION` or
`AWS_PROFILE`; every AWS CLI call still receives both values explicitly. The
scripts never call `aws configure` and never write credentials.

Create or select a same-account Secrets Manager secret before deployment. Its
JSON value must contain the server-only values required by the current live
backend:

```json
{
  "DATABASE_URL": "postgresql://...",
  "COCKROACH_MCP_TOKEN": "<server-side Managed MCP token>",
  "ORION_SESSION_SIGNING_SECRET": "<32-byte-or-longer-random value>"
}
```

Use [`provider-secret.example.json`](provider-secret.example.json) only as a
key-shape reference. Never commit a populated copy. CloudFormation injects the
the Lambda environment contains only the secret ARN, and the Lambda cold-start
loader fetches required values from Secrets Manager before importing FastAPI;
the browser receives no database or MCP credentials.

The current backend wiring is explicit:

- `INFERENCE_PROVIDER=openrouter` selects the explicit OpenRouter gateway.
- `MODEL_NAME=deepseek/deepseek-v4-flash-0731` is the production primary and
  `MODEL_FALLBACK_NAME=qwen/qwen3.7-flash` is the only bounded fallback for
  transient provider failures. The response trace reports which model answered.
- `EMBEDDING_MODEL=openai/text-embedding-3-small` is requested at and checked
  for exactly `1024` dimensions.
- The OpenRouter key is loaded only from Secrets Manager at Lambda cold start;
  the browser and CloudFormation parameters never contain it.
- Bedrock/Luna is obsolete for this deployment. Its legacy adapters remain
  isolated in source for reference, but the production template and deploy
  script accept only `INFERENCE_PROVIDER=openrouter`.
- `COCKROACH_MCP_URL`, `COCKROACH_MCP_CLUSTER_ID`, and
  `COCKROACH_MCP_TOKEN` are the separate read-only Managed MCP boundary.
- `DATABASE_URL` points to CockroachDB Cloud; `DATABASE_SCHEMA` and
  `COCKROACH_MCP_DATABASE` default to `orion` but are deployment parameters.
- `ORION_COCKROACH_CA_CERT_URL` points to Cockroach Cloud's public cluster CA
  endpoint (`https://cockroachlabs.cloud/clusters/<cluster-id>/cert`). The
  packager bundles the PEM as `cockroach-root.crt`, and Lambda sets
  `PGSSLROOTCERT=/var/task/cockroach-root.crt` so `verify-full` remains enabled.
- `S3_REGION` is explicitly the CloudFormation region (`us-east-1`) and
  `S3_FORCE_PATH_STYLE=false`.

The browser and CloudFormation parameters never contain the OpenRouter key;
the Lambda cold-start loader reads it from Secrets Manager.

For production, `ORION_CORS_ALLOWED_ORIGINS` must include the deployed
CloudFront HTTPS origin as well as any explicitly required local test origins.
The deployment script rejects a production value that contains no HTTPS
origin, preventing a local-only `.env` from silently breaking the deployed UI.

## Lambda packaging and stacks

`bootstrap.yaml` creates a private, versioned deployment-assets bucket. The
main `template.yaml` creates the frontend bucket, artifact bucket, CloudFront
distribution/OAC, HTTP API, Lambda function, log group, IAM role, and API
routes. The two-stack sequence exists because a plain Lambda resource needs an
already-uploaded, versioned S3 deployment object before CloudFormation creates
the function.

The Lambda role is deliberately narrow:

- CloudWatch log writes to the Orion Lambda log group.
- `GetSecretValue`/`DescribeSecret` for the supplied provider secret.
- Versioned artifact object read/write/delete and bucket metadata.
  - No Bedrock permissions in the active OpenRouter branch.

The Lambda S3 path uses boto3's default credential chain. Static S3 access keys
are rejected for the live `s3` provider and remain available only for the
LocalStack adapter. This is important for Lambda IAM-role operation and avoids
creating long-lived access-key secrets.

## Read-only validation

From the repository root:

```bash
bash infra/deploy/scripts/validate.sh --skip-docker
```

This verifies the exact Orion Git checkout, AWS identity, both CloudFormation
templates through `aws cloudformation validate-template`, and the absence of
credential-shaped material. It does not create, update, or delete AWS
resources. Omit `--skip-docker` for Dockerfile parsing when Docker BuildKit is
available. `sam` is intentionally not required.

### Docker-unavailable `uv` packaging fallback

The normal packaging path uses the pinned Lambda Python 3.11 image. Without a
running Docker daemon, use the explicit fallback for the selected target:

```bash
ORION_LAMBDA_ARCHITECTURE=arm64 \
ORION_COCKROACH_CA_CERT_URL=https://cockroachlabs.cloud/clusters/<cluster-id>/cert \
bash infra/deploy/scripts/package-lambda.sh --uv-fallback
```

The fallback requires `uv`, a working `python3` executable for ZIP assembly,
and the public Cockroach CA URL. It resolves Python 3.11 binary dependencies
for the selected manylinux target with `uv pip --only-binary`, copies only the
backend package and Lambda handler into a temporary staging directory, bundles
the CA certificate, and writes the zip under `.aws-build/`. The deploy script
selects this mode automatically when Docker is unavailable. ARM64 is the
current production target and is supported by the pinned manylinux wheel set.
Set `ORION_LAMBDA_ARCHITECTURE=x86_64` explicitly when deploying to an
x86_64-only build environment.

The AWS identity check is:

```bash
aws sts get-caller-identity \
  --profile admin-azhar-freetrial \
  --region us-east-1
```

## Dry-run and deployment

The dry run only validates the provider secret's existence and prints the
stack plan. It does not build, upload, or mutate AWS resources:

```bash
ORION_STACK_NAME=orion-production \
ORION_PROVIDER_SECRET_ARN=arn:aws:secretsmanager:us-east-1:123456789012:secret:orion/providers-example \
ORION_CORS_ALLOWED_ORIGINS=https://example.invalid \
bash infra/deploy/scripts/deploy.sh --dry-run
```

Replace the example ARN and origin with real values. Do not put secret values
in shell history or command arguments. A real deployment also requires the
non-secret Cockroach Managed MCP endpoint and cluster ID:

```bash
ORION_STACK_NAME=orion-production \
ORION_PROVIDER_SECRET_ARN=... \
ORION_CORS_ALLOWED_ORIGINS=https://your-frontend.example \
ORION_COCKROACH_MCP_URL=https://your-managed-mcp-endpoint \
ORION_COCKROACH_MCP_CLUSTER_ID=... \
ORION_COCKROACH_CA_CERT_URL=https://cockroachlabs.cloud/clusters/<cluster-id>/cert \
bash infra/deploy/scripts/deploy.sh
```

Optional values include `ORION_FRONTEND_BUCKET_NAME`,
`ORION_ARTIFACT_BUCKET_NAME`, `ORION_CLOUDFRONT_ALIASES`,
`ORION_ACM_CERTIFICATE_ARN`, `ORION_DEPLOYMENT_BUCKET_NAME`, and Lambda sizing
parameters. `BudgetLimitUsd` is capped by the template at `20`; optionally set
`BudgetAlertEmail` to receive the SNS notifications (the subscription must be
confirmed). Leave bucket names empty to let CloudFormation generate globally
unique names. Custom CloudFront aliases require an ACM certificate in
`us-east-1`. Wildcard CORS is rejected by the script.

## USD 20 budget boundary

The budget is account-wide for the CloudFormation deployment account, not just
for one resource. Its limit is fixed at or below USD 20 per calendar month.
When AWS Budgets reaches the actual or forecasted threshold, the automatic
budget action attaches a deny policy to the Orion Lambda role. That blocks
future-only Bedrock/cloud-transcription calls and versioned artifact writes.
The active OpenRouter inference spend is outside AWS Budgets and must be capped
separately in the OpenRouter account/key. The budget does not delete the stack
or stop CloudFront/API Gateway/Lambda billing already incurred, and AWS
Budgets can report spend hours after it occurs. Treat the budget as a safety
brake, not a guaranteed hard invoice ceiling.

The SNS topic is created by the stack so notifications can be inspected even
when no email is configured. The optional email parameter creates a normal
SNS email subscription that requires confirmation. Do not put credentials or
personal tokens in the parameter file.

The active inference provider is passed explicitly to CloudFormation:

```bash
# Active production path (OpenRouter key remains in Secrets Manager)
ORION_INFERENCE_PROVIDER=openrouter \
ORION_OPENROUTER_MODEL_NAME=deepseek/deepseek-v4-flash-0731 \
ORION_OPENROUTER_FALLBACK_MODEL=qwen/qwen3.7-flash \
ORION_OPENROUTER_EMBEDDING_MODEL=openai/text-embedding-3-small \
ORION_OPENROUTER_EMBEDDING_DIMENSIONS=1024

# Disabled future-only Bedrock examples; never silently activated on failure
# ORION_INFERENCE_PROVIDER=bedrock
# ORION_BEDROCK_MODEL_ID=openai.gpt-5.6-luna
# ORION_INFERENCE_PROVIDER=bedrock-runtime
# ORION_BEDROCK_MODEL_ID=amazon.nova-micro-v1:0
```

The deployment script:

1. Validates both templates and verifies the existing Secrets Manager secret.
2. Deploys/updates the bootstrap package bucket.
3. Builds the Lambda package with Docker for the selected Lambda architecture.
4. Uploads the package with AES256 server-side encryption and captures its
   S3 VersionId and SHA-256 digest.
5. Deploys/updates the main plain CloudFormation stack with those exact code
   coordinates.

## Frontend publishing

After the API stack is healthy:

```bash
ORION_STACK_NAME=orion-production \
bash infra/deploy/scripts/publish-frontend.sh
```

This reads only stack outputs, builds Vite in live mode with the API endpoint,
syncs `dist/` to the private frontend bucket, and invalidates CloudFront. It
does not use `s3 sync --delete`; old objects are not removed implicitly.

## Teardown

Teardown requires an explicit confirmation string and retains versioned data:

```bash
ORION_CONFIRM_TEARDOWN=I_UNDERSTAND \
ORION_STACK_NAME=orion-production \
bash infra/deploy/scripts/teardown.sh
```

The script deletes the main stack and then the bootstrap stack. The artifact,
deployment-package, and log buckets are retained; their object versions are
not emptied or deleted by this script.

## External blockers and acceptance

The AWS profile has been verified in `us-east-1`. No live stack is claimed by
this infrastructure slice until all of the following are supplied:

- an existing Secrets Manager ARN containing a real CockroachDB Cloud URL and
  Managed MCP token;
- a real Cockroach Managed MCP URL and cluster ID;
- Docker availability for the Lambda package build;
- CloudFormation/IAM/S3/CloudFront/API Gateway/Lambda/Logs permissions for the
  active OpenRouter deployment (Bedrock permissions are future-only).

AIR-283 infrastructure acceptance requires a real stack in
`CREATE_COMPLETE`/`UPDATE_COMPLETE` with outputs for the private buckets,
CloudFront distribution, HTTP API, Lambda, and execution role. AIR-280 still
requires the live artifact write/read/version/checksum proof after that stack
is deployed. Missing external values are blockers, not reasons to substitute
mock evidence.
