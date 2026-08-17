<div class="orion-hero" markdown>

<p class="orion-kicker">ORION / MEMORY CONSTELLATION</p>

# Learn once. Remember differently.

Orion helps a learner find a missing reasoning step. The learner explains an
idea, checks the evidence, decides what to remember, and returns to a changed
question later.

[Open the production app](https://d35b4jhpypc315.cloudfront.net/app){ .md-button .md-button--primary }
[Start the quick start](start-here/quickstart.md){ .md-button }

</div>

## Read this first

Orion is a teach-back system. It is not a quiz bank. It does not assign a
permanent score to a learner.

The learner controls the important decisions:

1. The learner approves the learning map.
2. The learner chooses a quest to inspect.
3. The learner begins a teach-back only after the preview.
4. The learner chooses whether a gap becomes memory.
5. The learner can forget all learner data.

## The product in four moves

<div class="orion-card-grid" markdown>

<div class="orion-card" markdown>

### 1. Map

Orion turns a learning goal into a small constellation. The learner reviews the
map before use.

</div>

<div class="orion-card" markdown>

### 2. Teach

The learner can view any quest first. The learner starts a response only after
selecting **Begin teach-back**.

</div>

<div class="orion-card" markdown>

### 3. Decide

The response becomes evidence. The learner can save a hypothesis, correct a
gap, defer it, or confirm it.

</div>

<div class="orion-card" markdown>

### 4. Return

After confirmed memory, Orion retrieves the learner-approved memory and changes
the next mission.

</div>

</div>

## Current production boundary

<div class="orion-status" markdown>

The production frontend is served by private S3 through CloudFront. The API
runs through API Gateway and Lambda. CockroachDB Cloud stores durable learner
state. OpenRouter is the active inference provider. Client Whisper stays in the
browser. Bedrock and cloud speech adapters are future-only code.

</div>

## Choose a path

| If you want to... | Read |
| --- | --- |
| Run Orion in five minutes | [Quick start](start-here/quickstart.md) |
| Test the learner journey | [Manual walkthrough](use-orion/manual-walkthrough.md) |
| Understand preview and teach-back | [Inspect and teach a quest](use-orion/teach-back.md) |
| Explain the system to a judge | [Learning loop](concepts/learning-loop.md) |
| Deploy the app and docs | [Production deployment](operations/production-deployment.md) |
| Check what is real and what is not | [Evidence and limits](reference/evidence-and-limits.md) |

## Documentation rule

This site follows ASD-STE100-inspired writing rules. It uses short sentences,
active voice, stable terms, direct instructions, and explicit limits.

This site does not claim formal ASD-STE100 compliance. Formal compliance needs
the official specification and its controlled dictionary. See the [official
ASD-STE100 site](https://www.asd-ste100.org/).
