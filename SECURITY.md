# Security and privacy

This frontend demo is intentionally limited to synthetic learner data. Do not add real student records, private recordings, classroom identifiers, access tokens, or cloud credentials to fixtures, issues, screenshots, or commits.

The browser must never receive CockroachDB, Managed MCP, Distributed Vector Indexing, or S3 credentials. A production backend should authorize each request, apply learner/concept/consent filters server-side, use signed artifact URLs, and make deletion/tombstone behavior auditable.

For the AWS target, CockroachDB Cloud remains the durable memory source;
Distributed Vector Indexing and Managed MCP are read-only retrieval boundaries;
Bedrock Mantle GPT-5.6 Luna is server-side inference; and private, versioned S3
stores artifact bytes. Lambda may read only the named Secrets Manager secret
and should use its execution role for S3 access. The CloudFront frontend must
not contain database URLs, MCP tokens, Bedrock bearer tokens, AWS keys, or S3
presigned URLs with unnecessary lifetime.

The optional Whisper path is client-local voice drafting. Raw microphone audio
must be released after local transcription and only the learner-edited text may
reach the API. Model downloads are disclosed separately from learner-audio
upload.

Before public submission, inspect tracked files and evidence bundles for `.env`
files, credentials, signed URLs, database connection strings, raw audio, real
student data, and unredacted provider responses. Keep the MIT `LICENSE`, this
policy, `CONTRIBUTING.md`, the architecture, and the non-secret judge evidence
checklist in the public repository. No AWS Budget or cost-alert guardrail is a
completion requirement; secret isolation, least privilege, privacy, and honest
failure disclosure are.

If you find a security issue, do not open a public issue with sensitive details. Contact the repository maintainers privately and include a minimal reproduction without secrets or personal data.
