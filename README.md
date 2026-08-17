<p align="center">
  <img src="docs/assets/orion-readme-banner.svg" alt="Orion memory constellation banner" width="100%">
</p>

<div align="center">
  <p>
    <a href="https://d35b4jhpypc315.cloudfront.net/app?mode=live">Open the production app</a> ·
    <a href="https://d35b4jhpypc315.cloudfront.net/docs/index.html">Read the production documentation</a>
  </p>
  <p>
    <a href="https://d35b4jhpypc315.cloudfront.net/app?mode=live"><img src="https://img.shields.io/badge/OPEN_LIVE_WORKSPACE-2B7FFF?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Open live workspace"></a>
    <a href="#run-the-local-proof"><img src="https://img.shields.io/badge/RUN_LOCAL_PROOF-101831?style=for-the-badge&logo=gnubash&logoColor=white" alt="Run local proof"></a>
    <a href="https://d35b4jhpypc315.cloudfront.net/docs/index.html"><img src="https://img.shields.io/badge/DOCS_SITE-5B4BDB?style=for-the-badge&logo=readthedocs&logoColor=white" alt="Open documentation site"></a>
  </p>
  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1f2937.svg" alt="MIT license"></a>
    <a href="https://react.dev/"><img src="https://img.shields.io/badge/frontend-React%20%2B%20Vite-61dafb.svg" alt="React and Vite"></a>
    <a href="https://fastapi.tiangolo.com/"><img src="https://img.shields.io/badge/backend-FastAPI-009688.svg" alt="FastAPI backend"></a>
    <a href="https://www.cockroachlabs.com/"><img src="https://img.shields.io/badge/memory-CockroachDB-6933FF.svg" alt="CockroachDB memory"></a>
  </p>
  <p>
    <a href="docs/architecture.md">Architecture</a> ·
    <a href="infra/deploy/README.md">AWS deployment</a>
  </p>
  <p><sub>Goal → teach back → find a gap → choose memory → return to a changed mission</sub></p>
</div>

<details>
<summary><kbd>Contents</kbd></summary>

- [At a glance](#-at-a-glance)
- [The problem](#the-problem)
- [What Orion does](#what-orion-does)
- [Why Orion is different](#why-orion-is-different)
- [Decision outputs](#decision-outputs)
- [Core capabilities](#core-capabilities)
- [Architecture](#architecture)
- [Try the hosted demo](#try-the-hosted-demo)
- [Quick start](#-quick-start)
- [Run the local proof](#run-the-local-proof)
- [Provider and speech contract](#provider-and-speech-contract)
- [API surface](#api-surface)
- [Repository map](#repository-map)
- [Deployment](#deployment)
- [Security and privacy](#security-and-privacy)
- [Documentation](#documentation)
- [Contributing](#contributing)
- [License and attribution](#license-and-attribution)

</details>

> [!IMPORTANT]
> Orion has three explicit runtime modes. `live` uses the backend. `mock` is
> an interactive browser-local rehearsal. `replay` is a read-only fixture.
> A mock or replay result is not live provider evidence.

## 🧭 At a glance

<table>
  <tr>
    <td width="25%" align="center"><strong>01 / MAP</strong><br><br>Give Orion a goal. Review a small constellation of ideas and links. Approve the map before learning starts.</td>
    <td width="25%" align="center"><strong>02 / TEACH</strong><br><br>View any quest first. Then explain the selected mission by text or by an editable local Whisper transcript.</td>
    <td width="25%" align="center"><strong>03 / DECIDE</strong><br><br>Review the score, evidence, and bounded hypothesis candidates. Decide what to confirm, correct, defer, or dismiss.</td>
    <td width="25%" align="center"><strong>04 / RETURN</strong><br><br>Restart the workspace. Orion retrieves learner-approved memory and changes the next mission.</td>
  </tr>
</table>

<p align="center">
  <sub>Use the hosted app for the product flow. Use the repository evidence for the service proof.</sub>
</p>

## The problem

Many learning tools check whether a learner can select an answer. They do not
show whether the learner can explain the idea, connect evidence, or transfer the
idea to a new situation.

A model can also produce a useful-looking explanation of a learner's gap and
still be wrong. The learner must be able to inspect the evidence and decide
whether the gap becomes memory.

Orion asks a more useful question:

> What did the learner explain, what is still missing, and what should change
> the next learning action?

Orion does not assign a permanent learner score. It records a bounded,
learner-controlled learning decision.

## What Orion does

Orion follows one authority flow for every learning goal:

~~~text
 learner goal and audience
            |
            v
 bounded goal map and three independent quest missions
            |
            v
 learner views a quest before starting it
            |
            v
 typed teach-back or local Whisper transcript
            |
            v
 rubric score + evidence + bounded agent proposal
            |
            v
 learner confirms, corrects, defers, or dismisses
            |
            v
 CockroachDB event and projection + filtered DVI retrieval
            |
            v
 restart → read-only Managed MCP and DVI retrieval
            |
            v
 changed next mission + versioned Passport artifact in S3
~~~

The learner remains the authority for memory. The agent can propose a map,
evaluate an explanation, and propose a bounded next node. It cannot approve a
map, confirm memory, correct a learner, or erase a learner.

## Why Orion is different

Orion is not a flashcard with a galaxy skin.

| Common flashcard flow | Orion flow |
| --- | --- |
| Show a prompt. | Let the learner inspect a goal-specific quest before starting. |
| Check a short answer. | Ask for an explanation, an example, and evidence. |
| Store a score. | Store a learner-approved explanation gap with its evidence. |
| Repeat the same card. | Retrieve approved memory and change the next mission. |
| Hide model uncertainty. | Show the rubric score, learner confidence, and agent proposal confidence separately. |

This makes the constellation useful. A star is not only decoration. It can
represent an approved idea, an evidence link, a teach-back attempt, a bounded
practice proposal, or a confirmed memory.

## Decision outputs

<table>
  <tr>
    <td width="33%" align="center"><strong>🟢 ACCEPTED</strong><br><br>All required rubric moves are present. Orion does not create a new practice gap.</td>
    <td width="33%" align="center"><strong>🟠 NEEDS REVISION</strong><br><br>At least one required move is partial or missing. Orion shows one clear next move and keeps the decision with the learner.</td>
    <td width="33%" align="center"><strong>🔵 UNCERTAIN</strong><br><br>The response does not provide enough evidence for a clear result. The hypothesis remains pending until the learner decides.</td>
  </tr>
</table>

The rubric uses these values:

| Observation | Score contribution |
| --- | ---: |
| Present | 100% |
| Partial | 50% |
| Uncertain | 25% |
| Missing | 0% |

Orion reports three separate signals:

- **Rubric score**: the result for the selected mission's required moves.
- **Learner confidence**: the learner's self-rating from 1 to 5.
- **Agent proposal confidence**: the model's bounded proposal metadata.

An unresolved response can produce at most three independent hypothesis
candidates. The learner can select at most one candidate for the active
constellation. Other candidates remain in attempt history. They do not become
active stars.

The active constellation also has a growth policy:

- one new practice proposal per teach-back at most;
- three approved practice nodes at most in the active map;
- an accepted teach-back creates no practice star;
- repeated requests reuse an available practice slot instead of growing an
  unlimited star field.

## Core capabilities

| Capability | What Orion ships |
| --- | --- |
| Goal-first learning | A learner name, topic, outcome, audience, and optional background create a goal-specific map. |
| Three quest contexts | Explain the idea, make it concrete, and test it with evidence. Each quest has its own title, description, prompt, scaffold, and mission ID. |
| Preview before action | **View quest details** changes the preview only. It does not start a teach-back or bind the learner to that quest. |
| Teach-back input | Typed input is always available. Local Whisper can draft a response in a browser Worker. |
| Evidence review | The response is mapped to required moves. The UI shows the score, status, evidence, next move, and confidence signals. |
| Learner control | Confirm, correct, defer, and dismiss are explicit commands. The agent cannot make these decisions. |
| Persistent memory | CockroachDB Cloud stores transactional events and current projections. |
| Filtered retrieval | CockroachDB DVI stores 1,024-dimensional vectors. Retrieval filters by learner, concept, status, and consent. |
| Read-only context | Managed MCP supplies a fixed, read-only retrieval boundary. The model cannot choose arbitrary SQL or write tools. |
| Adaptive return | Restart and retrieval can change the next mission because of confirmed memory. |
| Passport artifact | Private, versioned S3 stores the learner Passport artifact with version ID, checksum, and lineage. |
| Full erase | The learner can delete session data, vectors, events, projections, and referenced Passport artifacts, then return to registration. |
| Bounded agent | The workflow exposes map proposal, teach-back evaluation, and next-node proposal. It is not an autonomous multi-agent loop. |
| Public docs | MkDocs provides the live documentation site and the same architecture and safety boundaries. |

## Architecture

See [`docs/architecture.md`](docs/architecture.md) for the active service
boundaries.

### Full production architecture

<p align="center">
  <img src="public/assets/diagrams/orion-production-architecture.gif" alt="Animated Orion production architecture: browser, CloudFront, API Gateway, Lambda, AI agent, CockroachDB memory, OpenRouter inference, Managed MCP, and versioned S3 artifacts" width="100%">
</p>

### CockroachDB memory proof

<p align="center">
  <img src="public/assets/diagrams/orion-cockroachdb-memory-proof.gif" alt="Animated Orion CockroachDB memory proof: event, projection, DVI retrieval, and changed mission flow" width="100%">
</p>

## Try the hosted demo

- [Orion production app](https://d35b4jhpypc315.cloudfront.net/app?mode=live):
  the live CloudFront workspace.
- [Orion production documentation](https://d35b4jhpypc315.cloudfront.net/docs/index.html):
  the public MkDocs site.

The first live open can take several seconds. Lambda may be cold. The backend
may load the secret, open a CockroachDB TLS connection, and create or restore
the signed session projection. The UI labels this startup state and disables
processing actions until the snapshot and capability check are ready. This is
startup latency. It is not a hidden inference request.

Use **View quest details** to inspect a quest without starting it. Select a
quest only when you are ready to submit a teach-back. The three quest previews
remain goal-specific and do not reuse one generic mission summary.

## ⚡ Quick start

Run the commands from the repository root.

### Requirements

- Node.js 18 or newer.
- npm.
- Python 3.11 or newer.
- `uv` for the backend.
- Docker only for optional LocalStack or Lambda package checks.
- AWS CLI only for AWS validation or deployment.

### Install and run the frontend

~~~bash
npm ci
npm run dev -- --host 127.0.0.1
~~~

Open the Vite URL. The main workspace route is:

~~~text
http://127.0.0.1:5173/app?mode=mock&reset=1
~~~

Use `mode=mock` for an interactive local rehearsal. Use `mode=replay` for a
read-only fixture. Use `mode=live` only when the backend is configured.

Useful routes include:

| Route | Purpose |
| --- | --- |
| `/app?mode=mock&reset=1` | Fresh local interactive session. |
| `/app?mode=replay&scenario=memory-present` | Read-only memory-present fixture. |
| `/app?mode=replay&scenario=counterfactual` | Read-only same-seed deletion comparison. |
| `/app?mode=live` | Live backend path. Provider and dependency failures stay visible. |
| `/lab/constellation` | Visual and accessibility laboratory. |

### Run the backend locally

~~~bash
cd backend
uv sync --extra test --extra live
uv run uvicorn orion_backend.main:app --reload --port 8000
~~~

In another terminal, start the frontend against the local API:

~~~bash
VITE_ORION_MODE=live \
VITE_ORION_API_BASE_URL=http://127.0.0.1:8000 \
npm run dev -- --host 127.0.0.1
~~~

For a mock backend only, set `ENABLE_MOCK_DATA=true`. This path does not call
CockroachDB, Managed MCP, OpenRouter, S3, or LocalStack. Keep provider keys in
the backend environment. Do not put them in Vite variables.

### Build the public documentation

~~~bash
python3 -m pip install -r requirements-docs.txt
npm run docs:build
mkdocs serve --dev-addr 127.0.0.1:8001
~~~

Open `http://127.0.0.1:8001/`. The strict build writes the site to
`dist/docs/`. The production publish script uploads the frontend and docs
together to the private S3 bucket, then invalidates CloudFront.

## Run the local proof

Run the deterministic checks first:

~~~bash
npm run typecheck
npm run test
npm run lint
npm run build
node src/adapters/speech/clientWhisper/whisper.worker.bundle-check.mjs
git diff --check
~~~

Run the backend checks:

~~~bash
cd backend
uv run --extra test --extra live pytest
uv run ruff check .
~~~

The external integration tests are opt-in. See
[`docs/backend-runbook.md`](docs/backend-runbook.md) for provider commands.

## Provider and speech contract

- **Inference:** OpenRouter uses DeepSeek as the primary model and Qwen as the
  only bounded fallback.
- **Embeddings:** `openai/text-embedding-3-small`, checked at 1,024 dimensions.
- **Speech:** client-side Whisper in a browser Worker. Small is the default;
  Tiny, Base, and experimental Medium are available. Download progress is
  shown in bytes. Raw audio stays in the browser. Typed input remains available.
- **Future only:** Bedrock/Luna and cloud speech are isolated adapters. They
  are not fallback paths.

## API surface

The browser uses the typed Orion HTTP contract. Credentials stay server-side.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/healthz` | Process liveness. |
| `GET` | `/readyz` | Configuration readiness. |
| `GET` | `/api/v1/runtime` | Safe runtime, provider, and capability labels. |
| `POST` | `/api/v1/sessions` | Create a signed anonymous live session. |
| `GET` | `/api/v1/sessions/{session_id}/snapshot` | Restore the learner snapshot. |
| `POST` | `/api/v1/sessions/{session_id}/commands` | Run a validated learner command. |
| `GET` | `/api/v1/sessions/{session_id}/counterfactual` | Compare memory-present and memory-deleted paths. |
| `GET` | `/api/v1/sessions/{session_id}/passports/{passport_id}` | Read a session-scoped Passport. |
| `DELETE` | `/api/v1/sessions/{session_id}` | Erase the learner partition and referenced artifacts. |

Live session, snapshot, command, counterfactual, Passport, and erase routes
require `X-Orion-Session-Token`. Mock and replay use local adapters and do not
need live credentials.

## Repository map

| Path | Purpose |
| --- | --- |
| [`src/domain/`](src/domain/) | Learning contracts, quest generation, scoring, constellation policy, and speech types. |
| [`src/app/`](src/app/) | Runtime selection, session store, route shell, and browser state. |
| [`src/adapters/`](src/adapters/) | Mock, replay, HTTP, Whisper, and artifact adapters. |
| [`src/components/`](src/components/) | Constellation, teach-back, evidence review, Passport, and reusable UI. |
| [`backend/orion_backend/`](backend/orion_backend/) | FastAPI routes, bounded agent workflow, providers, repositories, vectors, MCP, and artifacts. |
| [`backend/tests/`](backend/tests/) | Unit, contract, policy, and opt-in integration tests. |
| [`infra/deploy/`](infra/deploy/) | Plain CloudFormation templates, Lambda packaging, validation, deployment, and frontend publish scripts. |
| [`public/assets/diagrams/`](public/assets/diagrams/) | Final PNG, GIF, Draw.io, and XML architecture sources. |
| [`docs/assets/orion-readme-banner.svg`](docs/assets/orion-readme-banner.svg) | Repository-local README hero banner. |
| [`docs/`](docs/) | Runbooks, contracts, evidence records, and public project notes. |
| [`docs-site/`](docs-site/) | MkDocs source for the public documentation site. |
| [`mkdocs.yml`](mkdocs.yml) | MkDocs site configuration and navigation. |

## Deployment

Plain CloudFormation deploys the `us-east-1` path:
`CloudFront/private S3 → API Gateway → Lambda/FastAPI → OpenRouter,
CockroachDB/DVI, Managed MCP, and versioned S3`.

Read [`infra/deploy/README.md`](infra/deploy/README.md) for the deployment
details. The scripts default to the AWS profile `admin-azhar-freetrial` and do
not write credentials.

~~~bash
AWS_PROFILE=admin-azhar-freetrial \
AWS_REGION=us-east-1 \
bash infra/deploy/scripts/validate.sh --skip-docker
~~~

After deployment, publish the frontend and documentation:

~~~bash
AWS_PROFILE=admin-azhar-freetrial \
AWS_REGION=us-east-1 \
ORION_STACK_NAME=orion-production \
bash infra/deploy/scripts/publish-frontend.sh
~~~

Secrets stay in Secrets Manager. AWS budget is capped at USD 20. OpenRouter
spend has a separate credit limit.

## Security and privacy

- The browser receives no AWS, database, MCP, S3, or OpenRouter credentials.
- Lambda reads the named Secrets Manager secret and uses its IAM role for S3.
- Frontend and artifact buckets are private. CloudFront uses Origin Access
  Control for frontend reads.
- API CORS accepts explicit origins. Production does not use wildcard CORS.
- Session routes use signed anonymous session tokens.
- DVI and Managed MCP retrieval use learner, concept, status, and consent
  filters.
- Model output is untrusted until the typed schema and policy checks pass.
- Learner approval is required before a gap becomes searchable memory.
- Reset deletes the learner partition and referenced versioned Passport
  artifacts. A non-identifying deletion audit marker remains.
- Raw microphone audio stays in the browser. Only edited text can reach the
  API.
- Do not commit `.env`, provider keys, database URLs, MCP tokens, signed URLs,
  raw audio, or real learner records.

See [`SECURITY.md`](SECURITY.md) for the public security and privacy policy.

## Documentation

- [Production documentation](https://d35b4jhpypc315.cloudfront.net/docs/index.html):
  the public MkDocs site.
- [`docs-site/index.md`](docs-site/index.md): documentation home and product
  boundary.
- [`docs-site/start-here/quickstart.md`](docs-site/start-here/quickstart.md):
  local and production start paths.
- [`docs-site/use-orion/manual-walkthrough.md`](docs-site/use-orion/manual-walkthrough.md):
  learner walkthrough.
- [`docs-site/use-orion/teach-back.md`](docs-site/use-orion/teach-back.md):
  quest preview, teach-back, and evidence review.
- [`docs-site/concepts/learning-loop.md`](docs-site/concepts/learning-loop.md):
  the core product loop.
- [`docs-site/concepts/architecture.md`](docs-site/concepts/architecture.md):
  active service boundaries.
- [`docs-site/concepts/data-and-privacy.md`](docs-site/concepts/data-and-privacy.md):
  data and privacy rules.
- [`docs-site/operations/production-deployment.md`](docs-site/operations/production-deployment.md):
  deployment and publish steps.
- [`docs/architecture.md`](docs/architecture.md): detailed backend authority
  boundaries.
- [`docs/contracts.md`](docs/contracts.md): frontend and HTTP contracts.
- [`docs/backend-runbook.md`](docs/backend-runbook.md): provider and database
  operations.
- [`docs/evidence/`](docs/evidence/): non-secret acceptance records.

The documentation uses ASD-STE100-inspired writing. It uses short sentences,
active voice, one term for one concept, and explicit limits. It does not claim
formal ASD-STE100 compliance. Formal compliance requires the official
specification and controlled dictionary.

## Contributing

1. Create one focused change.
2. Keep provider, database, vector, MCP, and S3 code behind typed ports and
   adapters.
3. Keep mock and replay behavior visibly labelled.
4. Add or update a deterministic test for a domain change.
5. Keep the learner approval and forget boundaries intact.
6. Keep the UI usable at mobile width and with reduced motion.
7. Do not add React `useEffect` to application source.
8. Run the frontend, backend, documentation, and security checks before a
   public release.
9. Do not add secrets or real learner data to fixtures, screenshots, issues,
   or commits.

Use one term for one concept. State what the system does. State what it does
not do. Label live, mock, replay, optional, unavailable, and not-tested
evidence.

## License and attribution

Orion application code is licensed under the MIT License. See
[`LICENSE`](LICENSE).

The project uses React, Vite, FastAPI, Pydantic, LangGraph, CockroachDB Cloud,
OpenRouter, Transformers.js-compatible client Whisper assets, AWS services,
MkDocs Material, and other open-source dependencies. Their licenses and
trademarks remain with their respective owners.

The visual language uses a supplied Orion design reference. The reference is
not required at runtime and does not grant a third-party license.

The repository contains synthetic fixture data for local mock and replay
paths. It does not contain real learner records or raw voice recordings.
