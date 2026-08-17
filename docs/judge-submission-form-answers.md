# Orion judge submission form answers

Use this file as the answer sheet for the hackathon form.

The answers use simple terms first. Technical terms are defined when they are
first used. `Live` means the deployed service path. `Mock` is a local browser
rehearsal. Mock results are not proof of external services.

The form answers separate three things:

- active product services;
- AWS deployment and safety services;
- disabled future alternatives.

This prevents an architecture option from being mistaken for a live feature.

## Links to paste

### Functional demo application

```text
https://d35b4jhpypc315.cloudfront.net/app?mode=live
```

### Demo video

```text
https://youtu.be/9Ey6sbUumvA?si=HsSoLB7e8RZjQFPP
```

### Public source repository

```text
https://github.com/azharizz/orion
```

The repository is publicly named `orion`. The application name and the
submitted product are Orion.

### Open-source license

```text
https://github.com/azharizz/orion/blob/main/LICENSE
```

The repository uses the MIT License.

## Form answers

### 1. URL to your functional demo application

```text
https://d35b4jhpypc315.cloudfront.net/app?mode=live
```

Orion runs in a web browser. No account or shared password is required. The
application creates a signed anonymous session for the learner.

To test the product:

1. Open the URL.
2. Wait for `LIVE BACKEND` if the page first shows `LIVE CONNECTING`.
3. Enter a learner name and a learning goal.
4. Generate and approve the learning map.
5. Select `View quest details` for any star.
6. Start a teach-back with typed text or an edited local Whisper transcript.
7. Review the score, evidence, and next move.
8. Decide whether the proposed gap becomes memory.
9. Restart and retrieve the workspace.
10. Check the changed mission, Passport artifact, and forget/reset controls.

The product proof is the complete loop, not only the galaxy view. The learner
can inspect any quest before starting it, explain an idea, see a rubric score
and evidence, choose whether a proposed gap becomes memory, restart to retrieve
that memory, observe a changed mission, and then forget the memory. Accepted
teach-backs do not create unnecessary practice stars. Unresolved practice is
bounded so the constellation does not grow forever.

Whisper is optional. The learner can choose Tiny, Base, Small, or Medium. Small
is the default. The browser reports model download bytes when the source gives
a total, keeps audio in a local Worker, and always provides typed input.

The first live connection can take several seconds. Lambda may be cold and
must load the server secret, open a TLS connection to CockroachDB Cloud, and
restore the session. The page shows this state. It does not run a hidden model
request during startup.

If a live provider or dependency is unavailable, Orion shows the failure. It
does not replace the live result with mock or replay data. For a local product
rehearsal, use `npm ci`, then `npm run dev -- --host 127.0.0.1`, and open
`http://127.0.0.1:5173/app?mode=mock&reset=1`.

### 2. URL to your open-source and public code repository

```text
https://github.com/azharizz/orion
```

The repository contains the React and Vite frontend, FastAPI backend, typed
agent boundary, CockroachDB migrations, provider adapters, client Whisper
worker, CloudFormation deployment, tests, documentation, fixtures, and setup
examples. Secrets and real learner audio are not included.

### 3. URL to your open-source license file

```text
https://github.com/azharizz/orion/blob/main/LICENSE
```

Orion is released under the MIT License.

### 4. Which CockroachDB tools are used?

Select:

```text
Cloud Managed MCP Server
Distributed Vector Indexing
```

The official product name is the CockroachDB Cloud Managed MCP Server. Orion
uses the server through an application-level read-only allowlist. The general
CockroachDB Cloud MCP product can expose read and write tools when a user grants
those permissions. Orion does not grant its agent write tools.

Orion uses CockroachDB Cloud as the durable memory source. It stores learning
events, current projections, approved memory, tombstones, and artifact
lineage.

Distributed Vector Indexing, or DVI, retrieves semantically related learning
evidence inside the CockroachDB boundary. DVI is not a second memory database.
Every retrieval is filtered by learner, concept, status, and consent. The vector
dimension is `1024`.

The Managed MCP path provides fixed, read-only context retrieval. The agent can
retrieve approved context through this boundary. It cannot write through MCP,
choose arbitrary SQL, or search another learner's data.

### 5. Which AWS Services are used?

Select:

```text
AWS Lambda
Amazon S3
Other AWS service: Amazon CloudFront, API Gateway HTTP API,
AWS Secrets Manager, AWS IAM, Amazon CloudWatch, AWS CloudFormation,
AWS Budgets, and Amazon SNS
```

Do not select Amazon Bedrock, Amazon SageMaker, Amazon ECS/EKS, or Amazon
Bedrock Agents for the active implementation. Those services are not used by
the deployed Orion inference path. The architecture diagram shows some of
these as clearly labelled alternatives only.

The deployment also includes a USD 20 monthly AWS Budgets safety boundary and
SNS notifications. This is not a guaranteed invoice ceiling because AWS cost
data can be delayed. OpenRouter billing is outside AWS Budgets and has a
separate provider credit limit.

### 6. How are the CockroachDB and AWS components meaningfully integrated?

The components form one learner-controlled loop:

```text
Browser
  -> CloudFront and private S3 frontend
  -> API Gateway HTTP API
  -> Lambda and FastAPI
  -> CockroachDB Cloud memory, DVI, Managed MCP, OpenRouter, and S3 artifacts
```

The agent evaluates a teach-back and proposes a learning gap. The learner must
confirm or correct that proposal before it becomes searchable memory.

Lambda writes the event and projection to CockroachDB Cloud in a transaction.
It sends the approved memory to the filtered vector index. On restart, DVI
and the read-only Managed MCP path retrieve only eligible context for that
learner. Orion then changes the next mission.

Lambda writes the Passport artifact to a private, versioned S3 bucket. The
application records the S3 version ID, checksum, source event, and lineage in
CockroachDB. CockroachDB and S3 cannot share one database transaction, so Orion
records an explicit artifact state and reports cleanup failure instead of
pretending that both stores changed atomically. Forgetting memory creates a
tombstone, removes it from search, and restores the comparison baseline.

CloudFront serves the frontend from a private S3 bucket through Origin Access
Control. API Gateway exposes the HTTP boundary. Secrets Manager keeps the
CockroachDB URL, Managed MCP token, session secret, and OpenRouter key on the
server. IAM and CloudWatch support the server boundary and redacted logs.

### 7. What date did you start this project?

```text
08-13-26
```

### 8. Explain any pre-existing code or work incorporated into the Project

The submitted Orion implementation was developed and prepared for the
submission period starting on `08-13-26`. This answer also discloses the
pre-existing project lineage instead of claiming that no earlier material
exists.

The repository includes normal open-source dependencies and generated lock
files, including React, Vite, FastAPI, Pydantic, LangGraph, Transformers.js,
AWS SDK libraries, CockroachDB client libraries, and MkDocs. It also includes
standard AWS and Draw.io service icons.

The product has the same project lineage as the earlier internal name
`Mnemosyne`. A pre-existing landing-page prototype, visual direction, and
initial product concept informed the current work. They were refactored into
Orion and are not presented as a separate completed product. During the
submission period, the project added the current goal-specific constellation,
quest preview, teach-back scoring, learner-approved memory, CockroachDB
persistence, DVI and Managed MCP retrieval, OpenRouter inference, private AWS
deployment, selectable client Whisper, reset/forget behavior, and public
documentation.

No proprietary third-party application code, real student records, private
learner audio, or secret credentials were imported into the repository.

### 9. Optional architectural diagram upload

Upload the PNG because the form accepts PNG, JPG, or PDF. Do not upload the
animated GIF or the editable Draw.io source to this field.

```text
public/assets/diagrams/orion-production-architecture.png
```

The diagram shows the learner browser, private CloudFront/S3 delivery, API
Gateway, Lambda/FastAPI, AI agent orchestration, CockroachDB Cloud, DVI,
Managed MCP, OpenRouter, versioned S3 artifacts, and the optional AWS service
alternatives. The alternatives are labelled as not active.

Before uploading, use the latest committed PNG. The local path above is for
the submitter's machine. The public repository path is:

```text
https://github.com/azharizz/orion/blob/main/public/assets/diagrams/orion-production-architecture.png
```

Optional supporting image:

```text
public/assets/diagrams/orion-cockroachdb-memory-proof.png
```

### 10. Feedback on CockroachDB AI tools and features

CockroachDB made the memory decision visible and testable. Durable events and
projections remain the source of truth. DVI adds filtered semantic retrieval.
Managed MCP adds a clear read-only context boundary. These roles are easy for
a judge to compare in the evidence trace.

The most useful improvement would be a single official example that shows the
full path from schema design to a filtered DVI query and a read-only Managed
MCP call. A small end-to-end example would reduce setup time and make the
security boundary easier to verify. Clearer guidance on testing DVI and MCP
with a least-privilege service account would also help teams produce safe
evidence sooner.

### 11. Submitter type

```text
Individual
```

### 12. Submitter country of residence

```text
Indonesia
```

### 13. Organization name

```text
Not applicable
```

### 14. Which AI tools were leveraged while working on this project?

```text
OpenAI Codex for development planning, implementation, code review,
test review, documentation, and browser QA.

OpenRouter for the deployed agent inference path:
- DeepSeek: deepseek/deepseek-v4-flash-0731 as the primary chat model.
- Qwen: qwen/qwen3.7-flash as the only bounded fallback.
- OpenAI text-embedding-3-small through OpenRouter for 1,024-dimensional
  embeddings.

Transformers.js with an on-device Whisper model in a browser Worker for
optional speech-to-text drafting. The available choices are Tiny, Base, Small,
and Medium. Raw audio stays in the browser. Only the learner's edited
transcript is submitted.
```

Bedrock/Luna and cloud speech are preserved only as disabled future adapters.
They are not active AI tools in the deployed Orion path.

## Short judge explanation

Orion is an AI teach-back system with learner-controlled memory. The agent
does not silently grade and remember a learner. It returns a typed score,
evidence, and next move. The learner decides what becomes searchable memory.

The durable loop is the differentiator:

```text
goal
  -> goal-specific constellation
  -> teach-back
  -> evidence and score
  -> learner memory decision
  -> CockroachDB event and projection
  -> DVI and Managed MCP retrieval after restart
  -> changed mission
  -> Passport artifact
  -> learner-controlled forget
```

The architecture proves that the AI output is a proposal. CockroachDB stores
the durable state. DVI and Managed MCP retrieve bounded context. AWS Lambda
keeps provider and database credentials on the server. Client Whisper is only
an optional local input method.

### Why this is more than a flashcard or a model wrapper

| Common pattern | Orion's different behavior |
| --- | --- |
| A card marks an answer right or wrong. | A teach-back returns a score, evidence, and one next move. |
| The model silently creates a learner profile. | The learner approves, corrects, defers, or dismisses each memory proposal. |
| A graph decorates a topic list. | The constellation shows goal-specific quests and the next mission changes after retrieval. |
| Practice items grow without a limit. | Accepted understanding creates no new practice star, and unresolved practice is capped. |
| Delete means clearing a screen. | Forget creates a durable tombstone and supports a full learner reset. |

## Submission checks before pressing Submit

- Confirm that the repository URL points to `https://github.com/azharizz/orion`.
- Upload the latest PNG after the final diagram commit.
- Confirm that the demo video is public and opens without a sign-in.
- Verify that the live app shows `LIVE BACKEND`, not `MOCK` or `REPLAY`.
- Do not claim Bedrock, SageMaker, ECS/EKS, or cloud speech as active services.
- Describe CockroachDB Managed MCP as read-only in Orion, while noting that
  the general CockroachDB Cloud MCP product supports permissioned read/write
  tools.
- Describe DVI as a CockroachDB retrieval index, not a separate memory store.
- Explain that the USD 20 AWS budget is a safety boundary, not a hard invoice
  cap, and that OpenRouter needs a separate credit limit.
- Do not paste AWS keys, OpenRouter keys, CockroachDB URLs, MCP tokens, or
  session tokens into the form.
- If the organizer requires every application line to be new after `08-13-26`,
  disclose the earlier Mnemosyne prototype exactly as stated and confirm the
  rule with the organizer before submission.

## Terminology references

These public references support the service names used above:

- [CockroachDB Cloud Managed MCP Server](https://www.cockroachlabs.com/docs/cockroachcloud/connect-to-the-cockroachdb-cloud-mcp-server)
- [CockroachDB Distributed Vector Indexing](https://www.cockroachlabs.com/blog/distributed-vector-indexing-cockroachdb/)
- [CockroachDB VECTOR type](https://www.cockroachlabs.com/docs/stable/vector)
