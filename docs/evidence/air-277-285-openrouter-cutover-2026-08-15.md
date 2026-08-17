# Orion AIR-277–AIR-285 live acceptance evidence (superseded)

Date: 2026-08-15 (Asia/Jakarta)
Run: `live-20260815-openrouter-gemini-01`
Repository: Orion / `orion-prep`
Git checkpoint: `df2d61c`
Evidence class: non-secret automated, deployed API, S3, and in-app Browser evidence.

This is a historical Gemini run retained for auditability. It is superseded by
`air-277-285-deepseek-qwen-live-2026-08-15.md`; Gemini is not an active Orion
production model.

This record contains no API keys, database URLs, MCP tokens, session tokens,
raw audio, signed URLs, or private learner data.

## Active decision

The production provider is OpenRouter. The deployed chat model is
`google/gemini-2.5-flash-lite`, selected because it returned the typed map
schema within the Lambda/API Gateway budget. The Themis `.env` model
`deepseek/deepseek-v4-flash-0731` was probed successfully but showed an
intermittent latency tail beyond the safe request budget; it remains an
explicit deployment override and is never silently selected.

Embeddings use `openai/text-embedding-3-small` with `dimensions=1024`, and
CockroachDB remains `VECTOR(1024)`. Client voice drafting uses local Whisper
`onnx-community/whisper-small.en`; only edited text is submitted. Bedrock
Mantle/Titan and cloud speech are future-only, disabled adapters.

## Deployed boundary

```text
CloudFront/private S3 → API Gateway HTTP API → Lambda/FastAPI
  → OpenRouter chat + embeddings
  → CockroachDB Cloud / DVI + read-only Managed MCP
  → private versioned S3 artifacts
```

Stack: `orion-production`, region `us-east-1`, AWS profile
`admin-azhar-freetrial`, status `UPDATE_COMPLETE`.

The Lambda environment contains only the Secrets Manager ARN. The server-only
secret contains the CockroachDB URL, Managed MCP token, session-signing secret,
and OpenRouter key. The frontend bundle, CloudFront objects, `/runtime`, and
browser network requests contain no provider credential. The stack leaves
`SecretsKmsKeyArn` empty, so Secrets Manager uses its AWS-managed encryption
key; no customer-managed KMS key is required for this path.

## Final live API run

All calls below went through the deployed API Gateway endpoint with a fresh
signed session. Values are summarized rather than copied from full response
bodies.

| Step | Result | Evidence |
|---|---|---|
| Create signed session | HTTP 200 | Opaque session grant returned; token not recorded |
| Missing session header | HTTP 401 | `a valid Orion session token is required` |
| Cross-session header | HTTP 401 | Session binding rejected |
| Snapshot | HTTP 200 | Initial snapshot version `0`, memory `none` |
| Live map proposal | HTTP 200 in 12.24s | 6 nodes, 7 relationships; provider `openrouter`; model `google/gemini-2.5-flash-lite`; request ID and latency trace present |
| Approve map | HTTP 200 in 8.19s | Map status `approved`, snapshot version `2` |
| Teach-back evaluation | HTTP 200 in 11.32s | Memory `hypothesis`; gap `HYPOTHESIS`; OpenRouter request ID and model trace present |
| Confirm gap | HTTP 200 in 10.60s | Memory `confirmed`; gap `CONFIRMED`; searchable `true` |
| S3 Passport | HTTP 200 | Version `zZU5qHPKEb4qfMLPfVFqZRUHozimLbl1`; logical key `passports/learner-anon-…/attempt-001.json`; source event `attempt-001` |
| S3 object head | AWS CLI HTTP success | Version matches the API manifest; metadata SHA-256 `73fe7438399042b668097c524423595bdf35699eb5d2e1876908d7fae160895a`; AES256 server-side encryption |
| S3 same-key version probe | AWS CLI HTTP success | Two writes to `evidence/air-280-versioning-probe.md` returned distinct versions `h3AofGwCMmq4yU7RTvT12U29lw62tTZr` and `UjWcH2QJQ5XCleYCRhr0w4FGZyOHGOp0`; both carried `source-event-id=air-280-versioning-probe` |
| Restart and retrieve | HTTP 200 in 15.69s | Memory source `cockroachdb-managed-mcp`; `CockroachDB Managed MCP` and `Distributed Vector Index` tool calls completed |
| Changed mission | Verified | Counterfactual before forget differed in scenario, evidence move, and scaffold |
| Forget/tombstone | HTTP 200 in 11.36s | Memory `forgotten`; gap `FORGOTTEN`; searchable `false`; default mission restored |
| After-forget counterfactual | HTTP 200 | Projection rebuilt; memory-present/deleted baseline returned |

The pre-confirmation counterfactual correctly showed no confirmed memory. The
post-confirmation, pre-forget counterfactual showed a changed mission versus
the deleted baseline. This proves the learner decision—not model output alone—
controls durable memory and the next mission.

## In-app Browser evidence

The deployed CloudFront URL was tested in the in-app Browser after the final
frontend bundle refresh.

- Runtime status visibly disclosed `LIVE BACKEND`, `openrouter`,
  `google/gemini-2.5-flash-lite`, `cockroach`, `MCP / available`, and
  `artifacts / s3`.
- Fresh live setup rendered `LIVE AGENT · PROPOSAL ONLY`; generating a goal
  rendered `LIVE AGENT · PENDING APPROVAL`, typed nodes, relationships, and an
  approval button.
- Approving the map rendered the constellation and opened the teach-back.
- Whisper displayed its on-device model name, local-only audio boundary,
  editable transcript disclosure, and typed fallback. The worker reached the
  ready state in the Browser.
- A deployed teach-back screenshot showed no visible horizontal overflow or
  clipped disclosure text at the checked desktop viewport. Browser diagnostics
  returned an empty application log list.
- Direct unauthenticated S3 requests returned HTTP 403 for both the artifact
  and frontend buckets, while the CloudFront origin returned HTTP 200.
- Previous responsive Browser evidence covered 320, 360, 768, 1024, and 1280
  CSS-pixel states; the final deployed refresh preserved the same frontend
  contract and labels.

## Automated gates

- Backend full suite: `87 passed, 9 skipped, 3 warnings`; the skips are
  explicitly gated Bedrock, CockroachDB, Managed MCP, and LocalStack probes,
  while the deployed live run above proves the required AWS-backed path.
- Backend Ruff: passed.
- Frontend: `20 test files / 116 tests passed`; typecheck, lint, and production
  build passed.
- Whisper worker bundle check: passed.
- CloudFormation `bootstrap.yaml` and `template.yaml`: AWS CLI validation
  passed.
- React `useEffect` scan: no usage in `src/`.

## Failure boundary

The configured Themis DeepSeek model produced explicit provider timeouts on
some deployed trials. The API returned HTTP 503 with the typed timeout detail;
it never showed mock or replay data. Production uses the faster explicit Gemini
selection, while the model override remains available for a deliberate probe.
Bedrock access remains an external AWS-account blocker and is not used as
OpenRouter evidence.
