# Orion AWS deployment runbook

This is the deployment contract and evidence gate for AIR-282 and AIR-285. It
describes the production boundary and the checks that must be recorded before
calling the complete AWS path accepted. The `orion-production` stack is
deployed for manual testing with the active OpenRouter path. Its Lambda reads
the server-only provider secret through Secrets Manager; CloudFront and the
browser never receive that secret.

Last local preflight: 2026-08-15.

## Target boundary

```text
Browser
  ├─ CloudFront HTTPS distribution
  │    └─ private S3 frontend bucket (Origin Access Control)
  └─ API base URL
       └─ API Gateway HTTP API
            └─ Lambda/FastAPI
                 ├─ CockroachDB Cloud: durable events, projections, memory
                 ├─ CockroachDB DVI: filtered vector retrieval index
                 ├─ Cockroach Managed MCP: fixed read-only retrieval tools
                 ├─ OpenRouter: DeepSeek primary → bounded Qwen fallback
                 ├─ OpenRouter: text-embedding-3-small, 1,024 dimensions
                 └─ versioned private S3: Passport/artifact objects

Client-side Whisper runs before this boundary and returns only editable text.
Raw audio is not sent to Lambda, OpenRouter, CockroachDB, MCP, or S3.
```

These roles must remain distinct:

| Concern | Production owner | Evidence required |
|---|---|---|
| Durable learning memory | CockroachDB Cloud transactions and projections | Restart test, SQL rows, status/tombstone proof |
| Retrieval | CockroachDB Distributed Vector Indexing plus read-only Managed MCP | Filtered query trace and source event IDs |
| LLM inference | OpenRouter chat completions with primary `deepseek/deepseek-v4-flash-0731` and one fallback `qwen/qwen3.7-flash` | Real request/response metadata and actual model ID |
| Embeddings | OpenRouter `openai/text-embedding-3-small` | Real vector probe with exactly 1,024 values |
| Artifacts | Private, versioned S3 bucket | Version ID, SHA-256, object-head proof |
| Voice drafting | Client-side Whisper Worker | Raw audio stays in-browser; only edited text enters Orion |

Bedrock Mantle/Titan and cloud speech remain explicitly disabled future
adapters. They are not fallback paths and are not part of the active OpenRouter
acceptance claim.

## Current evidence status

The verified Orion checkout and latest recorded acceptance probes on 2026-08-15
have the following status:

- The AWS CLI is installed, `admin-azhar-freetrial` can answer
  `sts get-caller-identity`, and its configured region is `us-east-1`.
- The OpenRouter provider contract is implemented in source and CloudFormation
  with DeepSeek primary, Qwen fallback, `openai/text-embedding-3-small`, and
  requested `1024` dimensions.
- The current checkout contains `infra/deploy/bootstrap.yaml` and
  `infra/deploy/template.yaml`. Both are plain CloudFormation templates, and
  AWS CLI `validate-template` passed for both. `orion-production` is deployed
  in `UPDATE_COMPLETE` with private frontend/artifact buckets, CloudFront OAC,
  API Gateway HTTP API, Lambda, IAM, and a Secrets Manager dynamic reference.
- The deployed Lambda is `arm64`, matching the Docker build target and the
  compatible `psycopg-binary` wheel set. The package contains the live extra,
  and the real Cockroach Cloud CA is bundled for `sslmode=verify-full`.
- The application factory selects `OpenAICompatibleGateway` only when the
  explicit provider is `openrouter` or `openai-compatible`; runtime metadata
  preserves the `openrouter` label. Bedrock adapters remain opt-in future
  paths.
- CockroachDB write/restart/tombstone acceptance returned `4 passed`.
- Managed MCP read-only retrieval acceptance returned `1 passed`.
- The current Secrets Manager secret includes `OPENROUTER_API_KEY`; its value
  was never printed or copied into the repository. Lambda resolved it
  server-side and the deployed OpenRouter flow returned structured traces.
- The final live run proved signed sessions, map approval, teach-back
  evaluation, exact-dimension embedding persistence, CockroachDB restart and
  DVI/MCP retrieval, S3 artifact lineage, and forget/tombstone behavior.
- The DeepSeek model is the production primary. A single Qwen fallback is used
  only for transient provider failures and is disclosed in the response trace.

Do not silently replace OpenRouter with Bedrock or a local fixture. Missing
OpenRouter credentials are an explicit deployment blocker, not successful
inference evidence.

## Prerequisites

Install or make available on the deployment host:

- AWS CLI v2 and the already configured `admin-azhar-freetrial` profile;
- Python 3.11 and the AWS CloudFormation deployment prerequisites;
- Node.js 20+, npm, `uv`, and the repository test dependencies;
- a CockroachDB Cloud cluster with a CA certificate and a server-only `DATABASE_URL` using `sslmode=verify-full`;
- a CockroachDB Managed MCP endpoint, cluster ID, and read-only bearer token;
- an OpenRouter account/key with a separate credit limit no higher than USD 20;
- `OPENROUTER_API_KEY` stored only in Secrets Manager;
- an S3 artifact bucket and a separate private frontend bucket, both owned by the deployment account;
- a CloudFront distribution using Origin Access Control for the frontend bucket; direct public S3 access must not be used;
- a Secrets Manager secret containing only server-side provider credentials.

The deployment region is `us-east-1`. Do not run `aws configure` from the repository; use the existing profile explicitly.

## Read-only AWS preflight

Run from the repository root. These commands do not create or modify AWS resources and do not print secret values:

```bash
REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"
export AWS_PROFILE="admin-azhar-freetrial"
export AWS_REGION="us-east-1"
aws --version
aws configure get region --profile "$AWS_PROFILE"
aws sts get-caller-identity --profile "$AWS_PROFILE" --region "$AWS_REGION"
aws cloudformation validate-template --template-body file://infra/deploy/template.yaml --profile "$AWS_PROFILE" --region "$AWS_REGION"
aws secretsmanager describe-secret --secret-id "<Secrets Manager ARN>" --profile "$AWS_PROFILE" --region "$AWS_REGION" --query '{Name:Name,RotationEnabled:RotationEnabled}' --output json
```

These checks prove AWS identity, template validity, and secret metadata only.
They do not prove that the OpenRouter key exists or that a provider call can
succeed.

## Secrets Manager contract

The exact secret name or ARN is a deployment parameter. The Lambda execution role may read the secret; the browser, CloudFront, and S3 frontend objects may not. Use a JSON secret with these server-only keys:

| Key | Required value | Exposure rule |
|---|---|---|
| `DATABASE_URL` | CockroachDB Cloud URL with TLS verification | Secret; never log or pass as a CLI argument |
| `COCKROACH_MCP_TOKEN` | Managed MCP bearer token | Secret; never expose in `/runtime` or screenshots |
| `ORION_SESSION_SIGNING_SECRET` | Random session-signing value | Secret; never expose to the browser |
| `OPENROUTER_API_KEY` | OpenRouter API key | Secret; required only for the active OpenRouter provider |

Non-secret deployment configuration should remain separate:

```text
ENABLE_MOCK_DATA=false
ORION_RUNTIME_MODE=live
INFERENCE_PROVIDER=openrouter
MODEL_BASE_URL=https://openrouter.ai/api/v1
MODEL_NAME=deepseek/deepseek-v4-flash-0731
MODEL_FALLBACK_NAME=qwen/qwen3.7-flash
EMBEDDING_BASE_URL=https://openrouter.ai/api/v1
EMBEDDING_MODEL=openai/text-embedding-3-small
EMBEDDING_DIMENSIONS=1024
MODEL_TIMEOUT_SECONDS=30
MODEL_FALLBACK_TIMEOUT_SECONDS=20
EMBEDDING_TIMEOUT_SECONDS=30
MCP_TIMEOUT_SECONDS=8
EVALUATION_JOB_TIMEOUT_SECONDS=60
COCKROACH_MCP_URL=<deployment parameter>
COCKROACH_MCP_CLUSTER_ID=<deployment parameter>
COCKROACH_MCP_DATABASE=orion
DATABASE_SCHEMA=orion
OBJECT_STORE_PROVIDER=s3
S3_BUCKET=<deployment parameter>
S3_REGION=us-east-1
CORS_ORIGINS=<CloudFront origin only>
```

The Lambda cold-start loader fetches the required secret fields from Secrets
Manager and maps `OPENROUTER_API_KEY` to the internal model-key alias without
changing the explicit provider label. Do not put static `S3_ACCESS_KEY_ID` or
`S3_SECRET_ACCESS_KEY` into the secret; the Lambda execution role should
authorize S3. AWS documents the required
`secretsmanager:GetSecretValue` permission in [Lambda Secrets Manager guidance](https://docs.aws.amazon.com/lambda/latest/dg/with-secrets-manager.html).

### Why the key is not in CloudFront or plain Lambda configuration

CloudFront serves public JavaScript and can be inspected by every browser user;
putting the OpenRouter key in Vite variables, an S3 object, or a frontend
request would make the shared key recoverable and spendable by anyone. A plain
Lambda environment variable is server-side but still exposes the value to
principals that can read function configuration and makes rotation and audit
weaker. Lambda therefore receives only the secret ARN and calls Secrets
Manager at cold start.

The default stack leaves `SecretsKmsKeyArn` empty. Secrets Manager encrypts the
secret with the AWS-managed `aws/secretsmanager` key, avoiding the management
and per-key cost of a customer-managed KMS key while retaining encryption at
rest. A customer-managed key remains an optional CloudFormation parameter for
organizations that require a custom key policy. This is the cost/security
boundary: no frontend credential, no plaintext Lambda key, and no unnecessary
customer-managed KMS resource.

## CloudFormation deployment gate

The current infrastructure is plain CloudFormation under `infra/deploy/`. The
AWS CLI validation below is the current syntax gate. The template must provision
or reference:

- a private, versioned artifact bucket;
- a private frontend bucket and CloudFront Origin Access Control;
- API Gateway HTTP API and Lambda/FastAPI;
- Lambda execution-role permissions for the named secret, S3 artifact access,
  and CloudWatch logging. Bedrock IAM statements are conditional and omitted
  from the active OpenRouter branch;
- explicit CORS configuration for the CloudFront origin;
- stack outputs for the CloudFront domain, API URL, artifact bucket, and secret ARN (never secret values).

Required validation commands:

```bash
REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"
export AWS_PROFILE="admin-azhar-freetrial"
export AWS_REGION="us-east-1"
export ORION_STACK_NAME="orion"
export ORION_PROVIDER_SECRET_ARN="<Secrets Manager ARN>"
export ORION_CORS_ALLOWED_ORIGINS="<CloudFront HTTPS origin>"
export ORION_COCKROACH_MCP_URL="<Managed MCP endpoint>"
export ORION_COCKROACH_MCP_CLUSTER_ID="<Cockroach cluster ID>"
export ORION_COCKROACH_CA_CERT_URL="https://cockroachlabs.cloud/clusters/<cluster-id>/cert"
test -f infra/deploy/bootstrap.yaml
test -f infra/deploy/template.yaml
aws cloudformation validate-template --template-body file://infra/deploy/bootstrap.yaml --profile "$AWS_PROFILE" --region "$AWS_REGION"
aws cloudformation validate-template --template-body file://infra/deploy/template.yaml --profile "$AWS_PROFILE" --region "$AWS_REGION"
bash infra/deploy/scripts/deploy.sh
aws cloudformation describe-stacks --stack-name "$ORION_STACK_NAME" --region "$AWS_REGION" --profile "$AWS_PROFILE" --query "Stacks[0].Outputs"
```

Do not pass secret contents through `--parameter-overrides`. Use the secret ARN,
and ensure the Lambda role can read only that secret. Do not deploy by hand and
do not mark AIR-283/AIR-285 complete from a partially configured console.

## Provider acceptance probes

### OpenRouter chat and embeddings (active)

The active probe uses the server-side `OPENROUTER_API_KEY` from Secrets
Manager, never a shell argument or Vite variable:

```text
Base URL: https://openrouter.ai/api/v1
Chat:     /chat/completions
Primary:  deepseek/deepseek-v4-flash-0731
Fallback: qwen/qwen3.7-flash (one bounded attempt)
Embed:    /embeddings
Model:    openai/text-embedding-3-small
Dimensions: 1024
```

The probe passes only when chat output validates against the Orion Pydantic
contract and the embedding response contains exactly 1,024 finite numeric
values. Record provider, model, global region label, request ID, latency, and
failure category; redact prompts, responses, tokens, and learner text. Cover
401/403, 402, 404, 408/429, 5xx, timeout, malformed JSON/schema, and dimension
mismatch. The adapter allows no retry beyond its single schema-repair request.

The current checkout has unit coverage for these request and failure paths, and
the deployed CloudFront-to-Lambda probe must record the actual model returned
by the server-only secret. Gemini and Bedrock/Luna are not active production
choices.

### Disabled Bedrock Mantle / Luna (future only)

The live agent must call:

```text
Base URL: https://bedrock-mantle.us-east-1.api.aws/openai/v1
API:      Responses API
Model:    openai.gpt-5.6-luna
```

The probe passes only when the response contains non-empty structured output that validates against the Orion contract, captured provider metadata identifies `openai.gpt-5.6-luna`, and the request did not use mock or replay data. Record the request ID, latency, region, and model ID; redact prompts, responses, tokens, and credentials if they contain learner data.

The probe must also cover missing/invalid credentials, unsupported region/model, HTTP 429 throttling, timeout/network failure, and invalid JSON/schema output with exactly one repair attempt. Every failure must remain an explicit live provider error; it must not become a mock result or replay fixture.

This future-only probe is not part of the active OpenRouter acceptance gate.
The historical HTTP `401` is retained as account-specific context; it does not
change the current OpenRouter blocker.

### Disabled Titan Text Embeddings V2 (future only)

AWS documents `amazon.titan-embed-text-v2:0` as a text embedding model with a default 1,024-dimensional output. The application migration and provider response must agree exactly; no padding, truncation, or silent dimension change is allowed. See the [Titan V2 model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-titan-text-embeddings-v2.html).

A non-secret CLI smoke probe can be run with temporary files outside the repository:

```bash
probe_dir="$(mktemp -d)"
trap 'rm -rf "$probe_dir"' EXIT
printf '%s' '{"inputText":"Orion evidence retrieval probe","dimensions":1024,"normalize":true}' > "$probe_dir/request.json"
aws bedrock-runtime invoke-model --profile "$AWS_PROFILE" --region "$AWS_REGION" --model-id "amazon.titan-embed-text-v2:0" --content-type application/json --accept application/json --body "fileb://$probe_dir/request.json" "$probe_dir/response.json" >/dev/null
jq -e '.embedding | type == "array" and length == 1024' "$probe_dir/response.json"
```

This proves the account can invoke Titan and the response shape is compatible; it does not prove the application stored or retrieved a vector in CockroachDB.

The historical HTTP `429` throttling result does not prove Titan output or DVI
storage. It is retained only for the future Bedrock branch.

### CockroachDB Cloud, DVI, and Managed MCP

Run the backend preflight and additive migration plan from the server environment. The URL, CA path, and MCP token must come from the secret/runtime, not source control:

```bash
cd "$REPO_ROOT/backend"
set -a
source .env
set +a
ENABLE_MOCK_DATA=false uv run --extra live python -m scripts.preflight
ENABLE_MOCK_DATA=false uv run --extra live python -m scripts.migrate
ENABLE_MOCK_DATA=false uv run --extra live python -m scripts.migrate --apply
RUN_ORION_COCKROACH=1 uv run --extra live pytest tests/integration/test_cockroach.py -q
RUN_ORION_MCP=1 uv run --extra live pytest tests/integration/test_mcp.py -q
```

Evidence must show CockroachDB durable event/projection and tombstoned memory, DVI learner/concept/status/consent filters, and Managed MCP as the read-only retrieval path. A simulated MCP row or local vector result is not live proof.

Latest reported results: CockroachDB write/restart/tombstone — `4 passed`;
Managed MCP read-only retrieval — `1 passed`. These results cover durable
memory/tombstone behavior and the fixed MCP operation respectively. A separate
DVI retrieval result was not reported and remains pending.

### S3 artifact versioning

The artifact acceptance result must include two writes to the same logical key, two distinct S3 version IDs, matching SHA-256 checksums, and a failure case in which memory persistence and artifact failure remain separately visible. Verify the deployed bucket without printing object contents:

```bash
aws s3api get-bucket-versioning --bucket "$ORION_ARTIFACT_BUCKET" --region "$AWS_REGION" --profile "$AWS_PROFILE" --query Status --output text
```

The result must be `Enabled`. The browser must receive only an approved API response or a short-lived signed download URL; it must never receive AWS credentials.

## Runtime disclosure checks

`/healthz` is a liveness check and does not call external providers. Check
`/readyz` separately: it returns `503` when live provider construction failed,
while provider network or authorization failures remain explicit `503` errors
on the application routes. Do not use a successful liveness response as proof
of CockroachDB, MCP, OpenRouter, or S3 access.

Before recording evidence, query `GET /api/v1/runtime` and preserve the JSON without secrets. Labels must match the path being demonstrated:

| Path | Acceptable claim |
|---|---|
| `?mode=replay` | Deterministic synthetic fixture playback; read-only; no provider calls |
| `?mode=mock` | Interactive deterministic local state; no external provider calls |
| `?mode=live` with missing providers | Explicit unavailable/error state; not a successful AWS demo |
| `?mode=live` after all probes | Live backend, with real CockroachDB, DVI, Managed MCP, OpenRouter, and S3 traces; not currently available until the OpenRouter secret and probes pass |

If any live capability is unavailable, stop the live demo and use the labeled replay/mock path. Never describe a simulated tool row, fixture artifact, or local vector as an AWS result.

## Security, privacy, and repository gate

Before publishing a judge link:

- run secret scanning and inspect `git diff --check`;
- confirm no `.env`, provider token, database URL, AWS key, signed URL, or raw voice recording is tracked;
- use synthetic learner IDs and self-authored educational prompts only;
- confirm client Whisper submits only edited text and that raw audio is not in the production bundle or API requests;
- keep `SECURITY.md`, `CONTRIBUTING.md`, and the MIT `LICENSE` in the public repository;
- include architecture, deployment, evidence, and known-limitations links;
- describe runtime mode and provider evidence in the submission notes;
- do not add AWS Budgets, cost alerts, or another cost-reduction guardrail as a completion requirement. IAM, privacy, secret isolation, and honest failure disclosure remain mandatory.

See [`judge-evidence.md`](judge-evidence.md) for the non-secret evidence index and canonical judge sequence.

## Stop conditions

Stop and record a blocker when the verified checkout is not Orion, the AWS profile or region is wrong, CloudFormation validation fails, the OpenRouter secret is absent, OpenRouter returns an error or a dimension other than 1,024, CockroachDB/DVI/Managed MCP are not proven, S3 versioning/private access/CloudFront OAC are not proven, the UI labels mock/replay as live, a provider failure silently falls back, or any secret/raw learner audio appears in evidence.

## Disabled Bedrock alternatives

The active production target is OpenRouter. Bedrock is retained only as an
explicit future deployment option; a Bedrock result must never be presented as
OpenRouter evidence or activated after an OpenRouter failure.

If a future deployment intentionally selects the affordable Bedrock
alternative, the explicit configuration is:

```text
INFERENCE_PROVIDER=bedrock-runtime
BEDROCK_MODEL_ID=amazon.nova-micro-v1:0
```

This uses Bedrock Runtime Converse and keeps Titan V2 embeddings at exactly
1,024 dimensions. The runtime endpoint, UI disclosure, traces, and evidence
record must say `NOVA MICRO ALTERNATIVE`. Nova Micro does not satisfy the
Luna-specific AIR-279, AIR-284, or AIR-285 gate and must never be selected
silently after a Luna failure. See the [Amazon Nova Micro model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-micro.html).

## Two-phase CORS and CloudFront rollout

The API and frontend depend on each other's final URLs. Use this sequence:

1. Deploy with a temporary, controlled CORS origin; capture only stack outputs.
2. Read the API URL and CloudFront domain, then update CORS to only the final
   CloudFront HTTPS origin. Do not leave `*` or the temporary origin enabled.
3. Build with the returned `VITE_ORION_API_BASE_URL`, upload to the private
   frontend bucket, and invalidate CloudFront. Direct public S3 access remains
   denied.
4. Run the smoke flow through CloudFront: page load, `/api/v1/runtime`, session
   creation, snapshot bootstrap, and an explicit unavailable-provider response.
5. Record final URLs, stack ID, commit SHA, CORS origin, timestamp, and browser
   result without secrets or signed URLs.

The temporary-origin phase is not acceptance evidence. AIR-285 requires the
final CloudFront-to-API path and final CORS restriction.

## Signed anonymous sessions

The live browser creates an opaque session with `POST /api/v1/sessions`, then
sends `X-Orion-Session-Token` for snapshot, command, counterfactual, and
Passport requests. The server binds the HMAC-protected token to the session ID
and expiry. The browser stores only the token in session-scoped storage; no AWS,
database, MCP, OpenRouter, or S3 credential is returned. Mock and replay remain
local and do not require this token.

Acceptance must show one valid request and rejection of a missing, expired,
malformed, or different-session token. If the deployed build does not expose
this contract, AIR-285 remains pending; arbitrary session IDs are not access
control.
