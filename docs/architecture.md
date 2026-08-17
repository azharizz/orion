# Orion architecture

## Active target

```mermaid
flowchart LR
  learner["Learner"] --> ui["React/Vite Orion UI"]
  ui --> mode{"Explicit mode"}
  mode --> replay["Replay fixtures"]
  mode --> mock["Local mock state"]
  mode --> cloudfront["CloudFront / private S3"]
  cloudfront --> api["API Gateway HTTP API"]
  api --> lambda["Lambda / FastAPI"]
  lambda --> crdb["CockroachDB Cloud"]
  lambda --> dvi["CockroachDB DVI"]
  lambda --> mcp["Managed MCP read-only retrieval"]
  lambda --> openrouter["OpenRouter chat + embeddings"]
  lambda --> artifacts["Private versioned S3 artifacts"]
  ui --> whisper["Client Whisper Worker"]
  whisper --> transcript["Editable transcript only"]
  transcript --> ui
  futureBedrock["Future disabled Bedrock adapters"] -.-> lambda
  futureSpeech["Future disabled cloud speech adapters"] -.-> ui
```

The active provider contract is OpenRouter. The frontend calls only the
Orion HTTP contract in live mode. CockroachDB, DVI, Managed MCP, OpenRouter,
and S3 credentials stay on the server. Client Whisper is a separate local
input convenience: raw audio terminates in the browser Worker and only edited
text reaches the normal teach-back command.

Bedrock Mantle/Titan and cloud speech are not fallback paths. Their adapters
remain for a future explicitly selected deployment, with configuration shown
as disabled/commented examples. A failed OpenRouter request is a live error.

## Trust boundaries

| Boundary | Owner | Data allowed across it | Data forbidden across it |
|---|---|---|---|
| Browser to API | React transport / FastAPI | validated commands, snapshots, safe runtime labels, signed session token | AWS credentials, database URL, MCP token, OpenRouter key, raw audio |
| Lambda to CockroachDB | server repository | events, projections, learner-approved memory, tombstones | browser-originated SQL or model-generated SQL |
| Lambda to DVI | server vector store | filtered 1,024-dimensional vectors and retrieval metadata | unfiltered cross-learner search |
| Lambda to Managed MCP | fixed read-only client | allowlisted retrieval request and source records | write tools, arbitrary SQL, model instructions |
| Lambda to OpenRouter | typed gateway | bounded prompt, schema request, model response, redacted trace metadata | secrets in logs, raw audio, unvalidated model output |
| Lambda to S3 | artifact adapter | versioned artifact bytes and lineage manifest | public bucket access or browser credentials |
| Browser to Whisper | local Worker | audio frames and editable transcript inside the browser | audio upload to Orion, S3, OpenRouter, or cloud speech |

## Runtime modes

The browser selects replay, mock, or live explicitly. Replay is fixture
playback and is read-only. Mock is deterministic browser-local execution.
Live is the only mode that can make a provider claim, and it reports
unavailable dependencies rather than constructing mock repositories.

The backend rejects replay as a server runtime. In live mode it requires
CockroachDB, Managed MCP, an embedding provider, an inference provider, S3,
and signed-session configuration. Missing construction requirements produce a
visible unavailable state and HTTP 503 for dependent operations.

## Bounded agent path

The agent exposes only:

1. propose_learning_map;
2. evaluate_teach_back;
3. propose_next_nodes.

Each request retrieves context through the fixed Managed MCP boundary, sends a
bounded prompt to the configured provider, parses JSON, validates the typed
Pydantic contract, and allows at most one schema-repair request. Model output
cannot approve, confirm, dismiss, repair, or forget learner memory. Those
state transitions require explicit learner commands and CockroachDB
transactions.

The provider trace contains safe metadata only: provider label, model,
deployment region or global endpoint label, request ID when supplied, latency,
and failure category. Prompt text, credentials, raw audio, and full provider
responses are not evidence-safe trace fields.

## Provider contract

The target OpenRouter values are:

```text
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
```

The source and CloudFormation template accept `openrouter` explicitly. The
separate `openai-compatible` selector remains available for local compatibility
tests, but production deployment accepts only OpenRouter. The Qwen fallback is
one bounded request after a transient DeepSeek/provider-output failure; its
actual model ID is retained in the trace.

The embedding request explicitly asks for 1,024 dimensions. The provider must
return exactly 1,024 numeric values, and the vector store rejects a mismatch
before persistence.

Bedrock future examples remain:

```text
# FUTURE ONLY — disabled for the OpenRouter deployment
# INFERENCE_PROVIDER=bedrock
# BEDROCK_REGION=us-east-1
# BEDROCK_MODEL_ID=openai.gpt-5.6-luna
# BEDROCK_EMBEDDING_MODEL_ID=amazon.titan-embed-text-v2:0
# BEDROCK_EMBEDDING_DIMENSIONS=1024
```

No OpenRouter failure may activate those lines.

## Cost and failure policy

The target operational limits are:

| Limit | Target |
|---|---:|
| Primary model request timeout | 30 seconds |
| Qwen fallback request timeout | 20 seconds |
| Embedding request timeout | 30 seconds |
| Managed MCP timeout | 8 seconds |
| Teach-back worker lease | 60 seconds |
| Learning-map worker lease | 60 seconds |
| Lambda timeout | 60 seconds |
| API Gateway HTTP API integration | 30 seconds (AWS maximum) |
| Maximum input | 32,000 characters per bounded prompt |
| Maximum generated output | 1,536 tokens per bounded request |
| Schema repair | one additional request maximum |
| Provider fallback | one Qwen request after transient primary failure; one MCP timeout/throttle retry |
| AWS budget | USD 20 account-wide monthly cap |
| OpenRouter budget | separate account/key credit cap, at or below USD 20 |

These limits are enforced by the settings model, the OpenRouter gateway, and
the deployment parameters. Commands enqueue inference before the API Gateway
30-second integration ceiling; the asynchronous worker owns the longer model
budget. A timeout is returned explicitly rather than falling back to a local
fixture.

Failures are explicit and typed:

- 401/403: provider authentication or access denied;
- 402: provider credit or billing limit;
- 404: model or endpoint not found;
- 429: provider rate/quota limit;
- 408/5xx: provider timeout or transient server failure;
- invalid JSON or schema: malformed model output;
- wrong vector length: embedding dimension mismatch;
- missing secret or dependency: unavailable live runtime.

The UI shows the failure and keeps the learner's typed input. It never renders
replay fixture data as a live result. Gemini and Bedrock/Luna are disabled from
the production path.

## Persistence and retrieval

CockroachDB is the source of truth for immutable learning events, current
session projections, learner-confirmed gaps, interventions, audit records,
artifact manifests, and tombstones. DVI is a filtered retrieval index, not a
second memory authority. Queries must include learner, concept, status, and
consent filters.

Managed MCP is a fixed read-only retrieval boundary. The model cannot choose a
tool or write SQL. Retrieval traces identify operation, filters, source event,
and status without leaking private content.

Passport artifacts are stored under logical keys in a private versioned S3
bucket. Each successful write records version ID, checksum, source event, and
lineage. A failed write leaves an explicit artifact failure and does not erase
the durable memory transaction.

## Speech boundary

The production speech adapter is client-side Whisper at
onnx-community/whisper-small.en, loaded lazily in a Worker. The transcript is
editable and text-only at the API boundary. Typed input remains the
accessibility and reliability fallback.

Native browser SpeechRecognition and cloud transcription are future/manual
adapters and are disabled in the production contract. The production voice
component imports the Whisper adapter lazily; the browser adapter is retained
only for explicit compatibility tests.

## Repository ownership

- src/domain and src/adapters: browser contracts, mode separation, graph, and
  speech ports;
- backend/orion_backend: FastAPI routes, bounded workflow, repositories,
  vectors, MCP, provider gateways, and artifact adapters;
- infra/deploy: CloudFormation, Lambda packaging, private buckets, IAM, and
  deployment scripts;
- docs: public contracts, runbooks, evidence, and honest blocker records.

See contracts.md for wire fields, backend-runbook.md for local/provider
operations, aws-deployment-runbook.md for AWS deployment, and
judge-evidence.md for acceptance evidence.
