# Frontend contracts

The main learning contract is [`src/ports/orionApi.ts`](../src/ports/orionApi.ts). The asynchronous backend boundary is [`src/ports/orionTransport.ts`](../src/ports/orionTransport.ts). All adapters return the validated [`Snapshot`](../src/domain/types.ts) shape; the UI does not read provider-specific state.

The bounded model contract is [`src/ports/learningAgent.ts`](../src/ports/learningAgent.ts). It is intentionally separate from `OrionApi`: the agent proposes structured learning work, while the API owns learner approval, memory decisions, persistence, and retrieval.

## Snapshot contract

The snapshot includes:

- `mode`: `replay`, `mock`, or `live`, with visible label, scenario, description, and source;
- `snapshotVersion`: optimistic concurrency version returned by the backend after each mutation;
- `concept`: bounded concept-bank entry, allowed moves, and rubric version;
- `currentMission`, `defaultMission`, and `adaptedMission`, including required moves, scaffold, changed fields, memory reason, and source event;
- `attempt`: learner response, confidence, observations, evidence, peer question/response, mission ID, and stable event ID;
- `activeGap`: bounded hypothesis, status, learner correction, optional `connection`, evidence source, intervention ID, embedding reference, and `searchable` flag;
- `memoryTrace`: relational lookup, vector lookup, candidate similarity/filter fields, selected source event, and each tool-call status;
- `intervention`: the peer question, transfer prompt, version, and outcome;
- `passport`: learner-facing artifact plus manifest metadata (`s3Key`, version ID, checksum, source event IDs, storage label, and failure status);
- `learnerProfile`: the persisted, learner-entered display name used by the Passport projection. It is stored in the signed session snapshot and CockroachDB learner projection; it contains no login credential or cross-device identity;
- Passport profile: a presentation projection derived by `mockPassportProfileFor` from the persisted learner name and learning events. It contains only three allowlisted Lorelei portraits, page-scoped client-generated avatar seeds, completed-event counts, deterministic milestones, constellation stars, and a redacted share summary;
- `counterfactual`: same seed, memory-present mission, memory-deleted mission, deletion targets, projection-rebuild result, and conclusion;
- `learningGoal`, `learningMap`, `mapProposal`, `evaluationProposal`, `nodeProposals`, and `agentMode`: the goal context, proposed/approved learning structure, bounded agent outputs, pending recommendation records, and visible runtime mode;
- `operation`: explicit pending/success/error state and detail;
- `memoryState` and `eventLog`: learner-visible lifecycle state, not a permanent ability label.

The Zod parser in [`src/contracts/schemas.ts`](../src/contracts/schemas.ts) validates snapshots from both local adapters and FastAPI. The Python backend validates model output with Pydantic before returning it. A hypothesis is not a formal grade, diagnosis, or permanent learner label.

## FastAPI transport

The backend exposes:

| Route | Purpose |
|---|---|
| `GET /api/v1/runtime` | Safe mock/live/provider capability labels; no secrets or signed URLs |
| `GET /api/v1/sessions/{sessionId}/snapshot` | Bootstrap the complete validated snapshot |
| `POST /api/v1/sessions/{sessionId}/commands` | Apply one typed learner command with `Idempotency-Key` and `expectedSnapshotVersion` |
| `GET /api/v1/sessions/{sessionId}/counterfactual` | Load same-seed memory-present/deleted proof on demand |
| `GET /api/v1/passports/{passportId}` | Read the stored Passport projection |

The transport sends a client command ID in the request body and idempotency
headers. The backend returns the complete snapshot after a successful command;
409 means optimistic-version or idempotency conflict, and 503 means a required
live provider is unavailable. `useSyncExternalStore` owns the browser session
state, so no React `useEffect` is needed for bootstrap, command, or
counterfactual loading.

## Constellation Passport profile contract

The profile surface is a presentation projection, not a second memory source:

```text
Snapshot + mock profile adapter
        ↓
LearnerPassport
        ├── private profile card + local portrait selection
        ├── deterministic visited-star constellation
        ├── milestone list with learning-event meaning
        ├── redacted Web Share / clipboard summary
        └── private Evidence history with the existing Passport artifact
```

The share projection deliberately excludes raw response text, learner/session IDs, internal event IDs, confidence, retrieval similarity, S3 keys, checksums, and MCP/backend details. A future backend can replace the mock profile adapter with a learner-approved projection computed from immutable events without changing the component boundary.

Onboarding requires a trimmed `displayName` of 1–48 characters before Orion
proposes the first map. The browser sends it as part of the typed goal command;
the backend stores it as `learnerProfile.displayName` and the CockroachDB
`learner.display_name` projection. The name is not included in prompts sent to
OpenRouter. The current anonymous signed-session model restores it after a
refresh or restart of the same session; a new session does not imply the same
person.

`GapConnection` is the Missing-Link Forge payload: `evidenceIds`, a plain-language `relationship`, and an `explanation`. `GapDecisionInput` can carry that connection with `decision: "defer"` to save or update an editable hypothesis. A later `accept` or `correct` decision can activate the gap while retaining the connection; only a confirmed/repaired searchable gap can affect retrieval.

## Bounded agent contracts

`LearningAgentPort` has three named operations:

```text
proposeLearningMap(goal, context) → MapProposal
evaluateTeachBack(attempt, context) → EvaluationProposal
proposeNextNodes(reason, context) → NodeProposal[]
```

Every proposal carries `proposalId`, `mode`, `sourceRefs`, `sourceEventIds`, `confidence`, `approvalState`, `agentVersion`, and `rubricVersion`. Map nodes are typed as `goal`, `concept`, `skill`, `practice`, `evidence`, `mission`, `gap`, or `artifact`; relationships are typed as `supports`, `prerequisite`, `tests`, `evidence-for`, `leads-to`, or `repairs`.

The local implementation returns six deterministic map nodes, which the learner may rename or remove while staying within the 4–8-node boundary. A pending node recommendation is not part of the approved map. The frontend must not call CockroachDB, MCP, vector indexes, S3, or model credentials directly; the Python backend implements the provider boundary and returns contract-validated snapshots.

## Semantic galaxy view contract

The galaxy is a pure view projection, not an alternative source of learning truth. [`src/domain/constellation.ts`](../src/domain/constellation.ts) derives a `ConstellationModel` from the snapshot:

| Field | Contract |
|---|---|
| `layout` | `semantic-galaxy`; stable semantic anchors with a deterministic fallback for hand-authored nodes; the renderer translates them into a larger navigation-ring world and keeps dragged positions renderer-local |
| `nodes` | Stable ID, kind, state, plain-language label/detail, optional source ID, visual kind, and explicit actions |
| `edges` | Stable `from`/`to` node IDs plus a plain-language relationship label such as `showed`, `supports`, `suggests`, `unlocks`, `changes`, `retrieved from`, or `saved as` |
| node kinds | `mission`, `attempt`, `evidence`, `gap`, `intervention`, `artifact`, `quest`, and `portal` |
| states | Current/captured, hypothesis, confirmed/corrected/repaired, dismissed/forgotten/stale, supported/partial/unsupported, available/locked, ready/failed, and memory-present/deleted |
| actions | Inspect, start, confirm, correct, defer, dismiss, repair, forget, compare, or open the Passport |

`ConstellationGraph` uses the model for both the learner workspace and the lab: an interactive XYFlow galaxy with lightweight glyphs, deterministic navigation rings, stable straight relationship lines, fixed non-connectable handles, and renderer-local dragging. `LearningConstellation` provides the accessible `Graph in words` equivalent with ordinary HTML buttons, node details, source IDs, and an ordered relationship list. The equivalent must expose the same graph objects and relationships; it must not be a summary that drops the edges. No consumer may infer meaning from a coordinate, CSS color, hover state, or animation; atmospheric background motion and camera feedback never represent learning truth.

`LearnerFlow` derives the separate Mission Galaxy / Quest Orbit cards from the same snapshot. Each card is available or locked with a plain-language purpose and prerequisite. `/app/counterfactual` is the Twin Galaxies proof surface and uses the API's same-seed result rather than manufacturing a second graph state in the renderer.

Evidence Review's Missing-Link Forge is deliberately bounded to the returned evidence objects and native checkbox/select/textarea controls. It does not require drag-and-drop, creates no points or punitive failure state, and does not change retrieval until the learner makes a separate memory decision.

## Speech-to-text contract

The optional speech boundary is [`src/ports/speechToText.ts`](../src/ports/speechToText.ts). It is intentionally text-only:

```text
SpeechToText.dispatch(command)
        ↓ state updates
SpeechSessionState { status, permission, model, transcription, transcript, draft, error }
        ↓ final editable text only
existing responseText → OrionApi.submitAttempt
```

The declared command vocabulary is `request-permission`, `prepare-model`, `start-recording`, `stop-recording`, `cancel`, `retry`, and `reset`. `prepare-model` exposes local Whisper setup progress without changing the text-only API contract. The state vocabulary distinguishes idle, permission, ready, recording, stopping, model loading, transcribing, partial transcript, final transcript, cancelled, unsupported, and error states. Errors include an explicit code and whether retry is recoverable.

`SpeechDraft` always has editable text and `audioRetained: false`. `ClientWhisperSpeechToText` is the lazy production default: it runs `onnx-community/whisper-small.en` in a local Worker, maps partial/final results into the existing editor, and keeps raw audio in the browser. Browser support, permission, model-load, and transcription failures preserve the typed fallback. `BrowserSpeechToText` remains an explicit compatibility adapter under `src/adapters/speech/browserSpeech/` and is not imported by the production voice component.

Raw audio is not part of `SpeechSessionState`, `SpeechDraft`, `Attempt`, `Snapshot`, Passport payloads, local storage, or backend requests. The browser provider handles audio according to its own browser/runtime policy; Orion receives only the learner-edited transcript. A future model-backed adapter must preserve the same text-only contract.

## Runtime mode contract

| URL/build mode | Label | State and mutation behavior |
|---|---|---|
| `?mode=replay&scenario=<scenario>` or default | `DETERMINISTIC REPLAY` | Synthetic fixture playback; read-only mutation calls return an explicit replay error |
| `?mode=mock` | `LOCAL MOCK` | Interactive deterministic text heuristics and browser-local snapshot persistence; `reset=1` clears the checkpoint for a fresh run |
| `?mode=live` | Backend-reported live/mock capability | The HTTP transport calls FastAPI; missing provider configuration is shown as an explicit error and never becomes silent replay |

The runtime also accepts `VITE_ORION_MODE` and `VITE_ORION_API_BASE_URL` from `.env.example`. The API base URL is not a credential store. The browser never receives CockroachDB, MCP, DVI, model, or S3 credentials.

Direct `/app?mode=mock&reset=1` uses the goal-first setup. Compatibility aliases such as `/app/mission?mode=mock&reset=1` keep the seeded correlation fixture available for the existing end-to-end memory demonstration and route tests.

The first live load may take several seconds while the Lambda-backed API wakes
from standby and opens its database/provider connections. Orion shows this as
startup state, keeps actions locked, and does not run an inference request until
the signed snapshot and capability check are ready.

## Backend application endpoints

The current Python backend implements the following narrower session contract:

| Operation | Suggested endpoint | Contract notes |
|---|---|---|
| current snapshot | `GET /api/v1/sessions/:id/snapshot` | Complete validated snapshot and optimistic version |
| all learner commands | `POST /api/v1/sessions/:id/commands` | Typed command envelope, idempotency key, optimistic version, complete returned snapshot |
| runtime | `GET /api/v1/runtime` | Safe provider capability labels |
| Passport | `GET /api/v1/passports/:id` | Manifest-backed Passport projection; S3 credentials stay server-side |
| counterfactual | `GET /api/v1/sessions/:id/counterfactual` | Same learner/concept/seed comparison with explicit deletion targets |

The live backend must preserve the visible distinction between a hypothesis and a learner-confirmed memory, return provenance for mission changes, and report artifact failure separately from memory persistence. The client-only Whisper path terminates before this API at the edited text field; it does not upload audio or create a second evidence contract.

## AWS provider evidence boundary

The production target keeps provider responsibilities separate:

| Boundary | Contract |
|---|---|
| Durable memory | CockroachDB Cloud events, projections, learner-approved gaps, and tombstones |
| Retrieval | CockroachDB Distributed Vector Indexing with learner/concept/status/consent filters plus read-only Managed MCP tools |
| LLM inference | OpenRouter chat completions, primary `deepseek/deepseek-v4-flash-0731`, one bounded fallback `qwen/qwen3.7-flash`, global endpoint label |
| Embeddings | OpenRouter `openai/text-embedding-3-small`, requested and validated at exactly 1,024 dimensions |
| Artifacts | Private, versioned S3 objects with version ID and SHA-256 lineage |
| Voice | Client Whisper Worker ending at editable text; no audio API field; browser SpeechRecognition remains future/manual |

These names describe the active contract, not automatic provider success. Mock
and replay adapters must not be represented as OpenRouter or CockroachDB Cloud
evidence. A live provider failure is a visible error and never a silent mode
switch. The deployment and judge runbooks define the non-secret probes required
to promote the target contract to a captured live claim.
