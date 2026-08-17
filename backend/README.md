# Orion Python backend

This directory contains the FastAPI backend for the bounded learning agent. It
owns provider credentials, session snapshots, learner approval gates, durable
CockroachDB projections, filtered vector memory, Managed MCP retrieval, and the
versioned artifact boundary. The browser receives complete validated snapshots;
it never receives provider credentials or connects to a database directly.

## Run the mock API

```bash
cd orion-prep/backend
uv sync --extra test --extra live
ENABLE_MOCK_DATA=true uv run uvicorn orion_backend.main:app --reload --port 8000
```

Mock mode is a hard provider-isolation boundary: it does not contact
CockroachDB, Managed MCP, a model endpoint, S3, or LocalStack. Its runtime
response labels every simulated capability explicitly.

The frontend can use this backend with:

```bash
VITE_ORION_MODE=live \
VITE_ORION_API_BASE_URL=http://127.0.0.1:8000 \
npm run dev -- --host 127.0.0.1
```

## Live provider sequence

1. Copy `.env.example` to a server-only `.env` and fill values through the
   process environment. Rotate any credential that has previously been pasted
   into a chat or terminal. Do not put it in Vite variables, git, or command
   arguments.
2. Keep `ENABLE_MOCK_DATA=false` and run the read-only preflight:

   ```bash
   uv run --extra live python -m scripts.preflight
   ```

3. Review the additive migration plan, then apply it explicitly:

   ```bash
   uv run --extra live python -m scripts.migrate
   uv run --extra live python -m scripts.migrate --apply
   ```

   The migration runner renders only the validated `EMBEDDING_DIMENSIONS`
   integer, records checksums, serializes concurrent runners, and has no down
   command or destructive statement.
4. Start the API with the same environment. A missing model, embedding,
   CockroachDB, MCP, or artifact provider produces an explicit unavailable
   response; live mode never silently becomes mock mode.

`OBJECT_STORE_PROVIDER=localstack` is independent of `ENABLE_MOCK_DATA`, but a
full live session still requires the database, model, embedding, and Managed
MCP configuration. The LocalStack-only verification is intentionally isolated
in the opt-in integration test.

The backend MCP client is not the same client as Codex. Codex OAuth can verify
the cloud MCP server interactively, but FastAPI needs its own server-side
bearer token, cluster ID, and endpoint. The backend maps Orion retrieval
operations to Cockroach Cloud's read-only `select_query` tool using fixed
schema-qualified queries; it never forwards model-generated SQL.

The first live browser load can take several seconds while the Lambda function
wakes from standby (a cold start), loads server-only configuration, and opens
database/provider connections. This is startup latency, not an inference
request. The UI keeps actions disabled until the signed snapshot and runtime
capability check finish.

The first map command requires `displayName` (1–48 trimmed characters). Orion
persists the resulting learner profile in the session snapshot and the
CockroachDB `learner.display_name` projection. The name is returned to the
browser for Passport personalization but is removed from model prompts.

## LocalStack

From `orion-prep/`:

```bash
docker compose -f docker-compose.local.yml up -d
RUN_ORION_LOCALSTACK=1 uv run --extra live pytest tests/integration/test_localstack.py -q
```

The test creates/version-enables a bucket, writes two versions of one Passport
key, verifies checksums and reads both versions, then creates a short-lived
presigned URL. LocalStack is never used when `ENABLE_MOCK_DATA=true`.

## Test

```bash
uv run --extra test --extra live pytest
uv run --extra dev ruff check .
```

The provider integration tests are skipped unless their explicit environment
flags are set. The Cockroach test requires `RUN_ORION_COCKROACH=1` and a
server-side `DATABASE_URL`; MCP requires its real Managed MCP endpoint, cluster
ID, and backend token; LocalStack requires a running local service. Their skip
status is not a claim that the external provider has passed.

## Runtime boundary

`GET /api/v1/runtime` returns only safe capability labels. The bounded agent has
three operations—`propose_learning_map`, `evaluate_teach_back`, and
`propose_next_nodes`—and every result stays pending until a learner command
approves it. LangGraph runs a finite plan → retrieve → generate → validate →
explain graph; it is not an autonomous multi-agent loop. CockroachDB remains
the source of truth for structured memory, vectors are filtered retrieval
indexes, MCP is read-only retrieval for the live agent, and S3/LocalStack stores
versioned artifacts rather than learner memory.
