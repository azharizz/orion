# Orion backend runbook

This runbook covers the FastAPI service, the OpenRouter cutover contract, and
the server-only boundaries. It does not create AWS resources or modify
secrets.

## Runtime modes

| Setting | Meaning |
|---|---|
| ORION_RUNTIME_MODE=mock | deterministic local backend; no external provider calls |
| ORION_RUNTIME_MODE=replay | invalid for the backend; replay is client-only |
| ORION_RUNTIME_MODE=live | strict provider-backed construction; missing dependencies fail explicitly |
| ENABLE_MOCK_DATA=true | local repository and deterministic agent |
| ENABLE_MOCK_DATA=false | CockroachDB, provider, MCP, S3, and signed session requirements apply |

Live mode must never construct an in-memory repository or deterministic mock
agent after provider configuration fails. The service may start so its safe
runtime endpoint can disclose the problem, but dependent commands return a
visible unavailable error.

## Local setup

From backend/:

```bash
uv sync --extra test --extra live
ENABLE_MOCK_DATA=true ORION_RUNTIME_MODE=mock \
  uv run uvicorn orion_backend.main:app --reload --port 8000
```

The frontend can point at that API with:

```bash
VITE_ORION_MODE=live \
VITE_ORION_API_BASE_URL=http://127.0.0.1:8000 \
npm run dev -- --host 127.0.0.1
```

Do not put provider keys in Vite variables. The Vite environment may contain
only the public API origin and mode.

## OpenRouter environment contract

The target server environment is:

```text
ORION_RUNTIME_MODE=live
ENABLE_MOCK_DATA=false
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
DATABASE_SCHEMA=orion
COCKROACH_MCP_DATABASE=orion
OBJECT_STORE_PROVIDER=s3
S3_REGION=us-east-1
S3_FORCE_PATH_STYLE=false
ORION_SESSION_TTL_SECONDS=86400
```

`openrouter` is the explicit active provider selector. The separate
`openai-compatible` value remains available for other compatible gateways and
must not be used to disguise OpenRouter in runtime labels or traces.

Required non-secret environment fields:

| Field | Required live value |
|---|---|
| ORION_RUNTIME_MODE | live |
| ENABLE_MOCK_DATA | false |
| MODEL_BASE_URL | OpenRouter API base |
| MODEL_NAME | deepseek/deepseek-v4-flash-0731 |
| MODEL_FALLBACK_NAME | qwen/qwen3.7-flash |
| EMBEDDING_BASE_URL | OpenRouter API base |
| EMBEDDING_MODEL | openai/text-embedding-3-small |
| EMBEDDING_DIMENSIONS | 1024 only |
| DATABASE_SCHEMA | orion or an approved schema |
| COCKROACH_MCP_URL | Managed MCP endpoint |
| COCKROACH_MCP_CLUSTER_ID | Cockroach cluster identifier |
| COCKROACH_MCP_DATABASE | orion |
| OBJECT_STORE_PROVIDER | s3 |
| S3_BUCKET | private artifact bucket |
| S3_REGION | us-east-1 |
| CORS_ORIGINS | exact frontend origin list; never wildcard |

Required server-only secret fields:

```json
{
  "DATABASE_URL": "redacted CockroachDB Cloud URL",
  "COCKROACH_MCP_TOKEN": "redacted read-only Managed MCP token",
  "ORION_SESSION_SIGNING_SECRET": "redacted random signing value",
  "OPENROUTER_API_KEY": "redacted OpenRouter key"
}
```

The Lambda loader conditionally requires `OPENROUTER_API_KEY` when the active
provider is OpenRouter and maps it to the gateway's internal key field. The key
is never put in a deployment command, repository file, or frontend bundle.

Never store the database URL, MCP token, session secret, OpenRouter key, AWS
access key, or signed session token in evidence. Rotate any value previously
pasted into chat, a terminal transcript, or a public artifact.

## Provider request contract

The chat gateway sends bounded JSON-only agent requests to
OpenRouter chat/completions with:

- the configured model;
- temperature zero;
- system and user messages;
- JSON response format;
- no raw audio.

The embedding gateway sends text to OpenRouter embeddings and must validate:

- response is JSON;
- data contains one embedding;
- every value is numeric;
- length is exactly 1,024;
- only then is the vector eligible for CockroachDB DVI persistence.

The gateway sends the `dimensions: 1024` request field and rejects any response
that is not exactly 1,024 numeric values. It never pads or truncates a
1,024-dimensional response.

The bounded agent allows one schema-repair request after a validation failure.
If the primary DeepSeek chat request has a transient timeout, rate-limit,
server, network, or malformed-output failure, the gateway makes exactly one
Qwen fallback request. Authentication, billing, unknown-model, and invalid
request errors do not fall back. The trace reports the model that actually
returned the proposal, and the learner's input is preserved on failure.
Managed MCP has the same explicit eight-second aggregate budget and one retry
only for timeout/throttle handshakes; access, malformed-response, and other
configuration failures remain visible.

## Time, size, and cost limits

The active implementation limits are:

| Limit | Value |
|---|---:|
| Primary chat timeout | 30 seconds |
| Qwen fallback timeout | 20 seconds |
| Embedding timeout | 30 seconds |
| Managed MCP timeout | 8 seconds |
| Teach-back async lease | 60 seconds |
| Learning-map async lease | 60 seconds |
| Lambda worker timeout | 60 seconds |
| API Gateway HTTP API integration | 30 seconds (AWS maximum) |
| Maximum input | 32,000 characters per bounded prompt |
| Maximum generated output | 1,536 tokens |
| Schema repair | one request |
| Unbounded provider retries | forbidden |
| AWS account budget | USD 20 monthly maximum |
| OpenRouter credit cap | separate account/key cap at or below USD 20 |

The settings model enforces the input/output caps and the provider tests cover
the rejection path. AWS Budgets cannot limit OpenRouter charges; both controls
must be documented separately.

Expected failure categories:

- authentication/access: 401 or 403;
- credit/billing: 402;
- unknown model or endpoint: 404;
- quota/rate: 429;
- timeout or upstream failure: 408, 5xx, or network timeout;
- malformed JSON or schema: validation failure;
- wrong vector length: embedding dimension mismatch;
- absent server secret or dependency: configuration/unavailable.

Do not log authorization headers, prompt bodies, raw provider responses,
database URLs, or learner audio. Safe traces may contain provider, model,
endpoint label, request ID, latency, and category.

## Database, DVI, and MCP sequence

Run the read-only preflight first:

```bash
ENABLE_MOCK_DATA=false ORION_RUNTIME_MODE=live \
  uv run --extra live python -m scripts.preflight
```

Review the additive migration output, then apply it explicitly:

```bash
uv run --extra live python -m scripts.migrate
uv run --extra live python -m scripts.migrate --apply
```

The migration runner renders only the approved embedding dimension, records
checksums, serializes concurrent runners, and has no destructive down command.
Verify the final schema, vector column, and index with the non-secret migration
report and approved SQL metadata.

CockroachDB is the source of truth for events, projections, confirmed memory,
interventions, audit records, artifact manifests, and tombstones. DVI retrieval
must include learner, concept, status, and consent filters. Managed MCP maps
only to the fixed read-only retrieval operation and never accepts
model-generated SQL.

The acceptance path must prove restart persistence, correction, tombstone, and
forget behavior independently of an in-memory process restart.

## Session and HTTP boundary

Live clients create a signed session through POST /api/v1/sessions. Subsequent
session/passport routes require X-Orion-Session-Token. Tokens remain in browser
session storage only. Missing, forged, expired, or cross-session tokens return
401. Mock and replay remain local and do not require server authentication.

Learner deletion is an explicit signed-session operation:
`DELETE /api/v1/sessions/{session_id}`. The backend removes the current
learner-owned CockroachDB projection and exact versioned S3 artifacts, then
returns `{status: "erased", nextSessionRequired: true,
deletedArtifactCount: number}`. S3 failure aborts the relational transaction;
repeating the request is safe and returns an erased response with zero newly
deleted artifacts after the session projection is gone. The reset audit marker
contains no learner or session identifier.

The browser receives safe runtime labels only. Runtime status is capability
metadata, not proof that a lazy database, model, vector, MCP, or S3 operation
has succeeded.

## Client-side Whisper boundary

The active speech path uses the existing clientWhisper Worker and model
onnx-community/whisper-small.en. The Worker is lazy, produces an editable
draft, and never uploads raw audio. The final command contains transcript text
only. Typed input is the guaranteed fallback for unsupported hardware,
permission errors, model-load errors, and recognition errors.

Browser SpeechRecognition and cloud speech are future/manual adapters. They
must not be described as the active Orion transcription service. The current
voice component constructs Whisper lazily and keeps the browser adapter out of
the default production path.

## Verification

Frontend:

```bash
npm run typecheck
npm run test
npm run lint
npm run build
node src/adapters/speech/clientWhisper/whisper.worker.bundle-check.mjs
```

Backend:

```bash
uv run --extra test --extra live pytest
uv run --extra dev ruff check .
```

Provider tests are opt-in and must report skipped versus passed separately.
OpenRouter live evidence requires a redacted request result, model label,
request ID or equivalent, exact embedding length, and the commit/timestamp.
The deployed acceptance run uses DeepSeek as the primary and Qwen as the only
bounded fallback. Gemini and Bedrock/Luna are not production choices. The
active model and any fallback use must be recorded from the response trace.

### Why the first live connection is slower

The browser does not call the model while it is showing `LIVE · CONNECTING`.
It creates/restores a signed session, then waits for the Lambda-backed snapshot
request. On a cold Lambda, Secrets Manager loading and Python imports happen
before the service can answer; the first CockroachDB TLS connection and initial
session projection add more latency. Runtime capability disclosure is checked
after snapshot restoration to avoid waking a competing cold-start invocation.
The UI exposes these startup stages and keeps provider actions disabled until
they finish.
