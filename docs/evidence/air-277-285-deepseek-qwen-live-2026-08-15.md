# Orion AIR-277–AIR-285 current live acceptance evidence

Date: 2026-08-15 (Asia/Jakarta)
Run: `live-20260815-deepseek-qwen-02`
Repository: Orion / `orion-prep`
Git checkpoint: `3da8657a9f37bd6d2cbbb0b2960aa9eecc0e9554`
Evidence class: non-secret deployed API and in-app Browser verification.

This record supersedes the historical Gemini and Bedrock/Nova runs. It contains
no API keys, database URLs, MCP tokens, session tokens, signed URLs, raw audio,
or private learner data.

## Active provider decision

```text
INFERENCE_PROVIDER=openrouter
MODEL_NAME=deepseek/deepseek-v4-flash-0731
MODEL_FALLBACK_NAME=qwen/qwen3.7-flash
MODEL_BASE_URL=https://openrouter.ai/api/v1
EMBEDDING_MODEL=openai/text-embedding-3-small
EMBEDDING_DIMENSIONS=1024
```

DeepSeek is the only primary model. Qwen is the only bounded fallback, used at
most once for transient timeout, throttling, server, unavailable, or malformed
provider output. The selected model is written to the trace; the fallback is
never presented as DeepSeek. Gemini and Bedrock/Luna are not active production
paths.

## Deployed boundary

```text
CloudFront/private S3 → API Gateway HTTP API → Lambda/FastAPI
  → OpenRouter chat + embeddings
  → CockroachDB Cloud / DVI + read-only Managed MCP
  → private versioned S3 artifacts
```

| Item | Observed value |
|---|---|
| AWS profile | `admin-azhar-freetrial` |
| Region | `us-east-1` |
| Application stack | `orion-production` — `UPDATE_COMPLETE` |
| Inference provider | `openrouter` |
| Primary model | `deepseek/deepseek-v4-flash-0731` |
| Fallback model | `qwen/qwen3.7-flash` |
| Provider timeout | `8` seconds |
| Embeddings | `openai/text-embedding-3-small`, `1024` dimensions |
| Database/vector | CockroachDB Cloud, `VECTOR(1024)` |
| Managed MCP | available, fixed read-only retrieval boundary |
| Artifacts | private, versioned S3 |
| Sessions | signed, server-only session secret |

## Provider and end-to-end results

| Check | Result |
|---|---|
| Direct DeepSeek structured-output probe | HTTP 200; valid typed JSON; approximately 1.9 seconds |
| Direct Qwen structured-output probe | HTTP 200; valid typed JSON; approximately 0.8 seconds |
| Fallback behavior | First deployed live run exceeded the 8-second DeepSeek budget; exactly one Qwen fallback completed and the trace reported Qwen |
| Primary behavior | Fresh deployed acceptance run completed map proposal and teach-back with DeepSeek metadata |
| Live map proposal | HTTP 200; provider `openrouter`; model `deepseek/deepseek-v4-flash-0731` |
| Map approval | HTTP 200; map became `approved` |
| Teach-back evaluation | HTTP 200; provider/model trace present; memory hypothesis created |
| Confirmation/artifact | HTTP 200; confirmed memory, S3 artifact created, version metadata present |
| Restart/retrieve | HTTP 200; `cockroachdb-managed-mcp`; both retrieval tools `complete`; changed mission returned |
| Forget | HTTP 200; memory `forgotten`, searchable `false`, baseline mission restored |

The live acceptance path used a fresh signed session and did not display mock
or replay data after a provider or retrieval failure. The Managed MCP adapter
now makes at most one retry for a transient handshake timeout or throttling
response; authentication, malformed, and configuration failures remain
explicit failures.

## Initial live connection behavior

The Browser intentionally performs startup in stages:

1. `POST /api/v1/sessions` opens the signed anonymous session.
2. `GET /api/v1/sessions/{id}/snapshot` restores the durable learner snapshot.
3. Only after those complete does the UI request runtime capability status.

During this period the UI shows `LIVE · CONNECTING`, disables submission, and
states: “Opening a signed session and waking the API. First load can take a
few seconds; no provider action runs yet.” A cold Lambda, Secrets Manager
lookup, CockroachDB TLS connection, and durable session projection can each add
latency. This is startup latency, not a hidden model call. The verified Browser
run visibly transitioned from that state to `LIVE BACKEND` and disclosed the
DeepSeek/Qwen pair.

## In-app Browser verification

- Deployed URL: CloudFront `/app?mode=live&review=5`.
- Early reload state: `LIVE · CONNECTING`; staged copy and disabled action
  controls were visible.
- Recovered state: `LIVE BACKEND`; runtime disclosure showed OpenRouter,
  `deepseek/deepseek-v4-flash-0731`, fallback `qwen/qwen3.7-flash`, Cockroach,
  MCP available, and S3 artifacts.
- Browser diagnostics: application log list was empty.
- Screenshots of the connecting and recovered states were captured in the
  in-app Browser verification run; they were intentionally not written with
  credentials or signed URLs to the repository.

## Automated gates

```text
backend: 93 passed, 9 explicitly skipped provider integrations
backend Ruff: passed
frontend: 20 files, 118 tests passed
frontend typecheck: passed
frontend lint/UI contracts: passed
frontend build: passed
React useEffect scan: no usage in 72 source files
CloudFormation validation: passed
deploy script syntax: passed
git diff --check: passed
```

The nine backend skips are opt-in Bedrock, CockroachDB, Managed MCP, and
LocalStack integration probes; they are not silently reported as live passes.
The deployed acceptance run above separately proves the configured
CockroachDB/MCP/OpenRouter/S3 path.

## Remaining limitations

- DeepSeek latency is variable. If it exceeds the 8-second provider budget,
  Qwen may run once; this is visible in the provider trace.
- Bedrock/Luna and cloud speech code remain only as commented/future adapters
  for later migration. They are not deployed, selected, or used as fallback.
- Client Whisper remains local-only and optional; typed input is the guaranteed
  fallback. Raw audio does not leave the browser.
