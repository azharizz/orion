# Orion UX hardening evidence — 2026-08-15

This record covers the six Orion UX-hardening tickets AIR-291 through AIR-296.
It is intentionally non-secret: no learner response, session token, provider
key, database URL, MCP token, S3 object key, or private artifact checksum is
included.

## Runtime under test

- Frontend: private S3 through CloudFront `d35b4jhpypc315.cloudfront.net`.
- API: API Gateway HTTP API → `Orion-production-api` Lambda/FastAPI.
- Runtime: `live`, signed sessions, CockroachDB Cloud, DVI/vector storage,
  Managed MCP read-only retrieval, and versioned S3 artifacts.
- Active inference: OpenRouter `deepseek/deepseek-v4-flash-0731`, with the
  explicit bounded fallback `qwen/qwen3.7-flash`.
- Embeddings: OpenRouter `openai/text-embedding-3-small`, requested and
  checked at exactly 1,024 dimensions.
- Speech: client-side Whisper `onnx-community/whisper-small.en`; raw audio
  remains in the browser and only edited transcript text is submitted.
- Bedrock/Luna and cloud speech are disabled future-only adapters, never
  silent fallbacks.
- CloudFormation stack: `orion-production`, verified `UPDATE_COMPLETE` in
  `us-east-1`. The AWS budget boundary remains USD 20; OpenRouter spend must
  be capped separately at the provider account/key.

## Automated gates

After integrating the hardening workers:

- Frontend: 25 test files, 148 tests passed.
- Backend: 129 tests passed, 9 expected opt-in integration skips.
- Typecheck, ESLint, no-`useEffect` scan, UI contract checks, Ruff, Vite
  production build, and CloudFormation validation passed.
- No diff whitespace errors.

The nine backend skips are explicit Bedrock, CockroachDB, Managed MCP, and
LocalStack opt-in probes; they are not represented as live success.

## In-app Browser evidence

The deployed CloudFront path was exercised in a clean signed live tab after
the Lambda update:

1. Blank onboarding accepted a learner name and the goal `Photosynthesis`,
   with the outcome `Explain how plants turn light into stored chemical energy
   with evidence` for `a curious beginner`.
2. The live agent returned a goal-specific map with photosynthesis/light,
   inputs and outputs, chlorophyll, stored chemical energy, and evidence
   nodes. No correlation/ice-cream fixture text appeared.
3. Map approval completed through the shared processing state.
4. A live teach-back reached the real result panel: `Needs revision`, `83%`
   Orion rubric score, learner confidence `3/5`, agent proposal confidence
   `85%`, and a concrete next move. There was no parser error or mock/replay
   fallback.
5. The live hypothesis Forge saved and collapsed to selected evidence,
   relationship, and explanation with the exact disclosure:
   `Hypothesis saved — editable, not yet used for retrieval.`
6. Passport showed the persisted learner name `Azhar`.
7. Reset showed explicit confirmation and `Erasing learner data…` with a
   progress indicator, then returned to a blank registration form on a new
   signed session.
8. Responsive checks at 320, 360, 768, and 1280 pixels reported document and
   body scroll widths equal to the viewport width. Browser error/warning logs
   were empty.

Screenshots for the live map proposal, score/result panel, saved hypothesis,
reset confirmation, and blank registration were captured in the in-app
Browser trace for this delivery.

## Ticket evidence map

| Ticket | Evidence in this record and repository |
| --- | --- |
| AIR-291 | Shared `ProcessingButton`, map generation/approval/removal, hypothesis save/update, reset states; focused frontend tests and Browser busy-state observations. |
| AIR-292 | Live saved-hypothesis collapse with selected evidence only; `MissingLinkForge` focused tests. |
| AIR-293 | Signed live DELETE path, transactional reset tests, explicit confirmation, blank-registration Browser result. |
| AIR-294 | Deterministic score contract, nullable `nextMove` response validation, live 83% score panel, mock accepted/no-gap tests. |
| AIR-295 | Service-level teach-back context guard, one-pending/three-approved policy tests, truthful event-derived Passport counts. |
| AIR-296 | Live Photosynthesis map and mission content, mock/live relevance tests, no stale correlation fixture in the active path. |

## Honest boundaries

- This evidence does not claim Bedrock/Luna access; that AWS account path is
  disabled and remains separately documented for future use.
- Live provider calls are on-demand and can take several seconds on a Lambda
  cold start or provider response. The UI exposes the pending state and never
  substitutes local data.
- Replay fixtures remain deterministic and may contain historical examples;
  they are labeled replay/illustrative and are not presented as live learner
  evidence.
