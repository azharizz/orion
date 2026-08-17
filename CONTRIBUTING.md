# Contributing

## Development rules

- Keep backend, MCP, CockroachDB, vector, model, and S3 concerns behind typed ports and adapters.
- Use synthetic fixture data only.
- Do not add `useEffect` to application code. Route data, explicit event handlers, and local reducer/state are the intended state model.
- Keep mocked/replay behavior visibly disclosed in the UI.
- Add or update a deterministic test when changing the memory loop.
- Run `npm run typecheck`, `npm run lint`, `npm run test`, and `npm run build` before opening a change.
- Treat AWS names as evidence-controlled claims: CockroachDB Cloud is durable memory, DVI and Managed MCP are retrieval tools, Bedrock Mantle Luna is target inference, and versioned S3 is artifact storage.
- Keep AWS credentials in the configured profile/Secrets Manager boundary; never put provider secrets in Vite variables, fixtures, screenshots, or command arguments.

## Change checklist

- Does the change preserve learner correction and forget semantics?
- Does it preserve the same-seed deletion counterfactual?
- Does it work at mobile width and with reduced motion?
- Does it avoid credentials, hardcoded environment paths, and real learner data?
- Does the public documentation still describe what is mocked?
- If it changes deployment or provider behavior, does [`docs/judge-evidence.md`](docs/judge-evidence.md) state the exact non-secret proof required?
- Does it preserve the explicit distinction between replay/mock rehearsal and a real live-provider claim?
