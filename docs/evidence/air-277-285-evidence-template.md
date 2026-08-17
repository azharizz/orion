# AIR-277–AIR-285 evidence record

Use one copy for each acceptance run. This file is intentionally non-secret.
Never paste an OpenRouter key, AWS credential, database URL, MCP token, signed
session token, raw audio, learner-identifying data, or provider response body
containing private text.

## Run metadata

```text
run_id:
utc_started_at:
commit_sha:
repository: Orion
runtime_mode: mock | replay | live
aws_profile: admin-azhar-freetrial | not applicable
aws_region: us-east-1 | not applicable
cloudfront_url: redacted or omitted
api_url: redacted or omitted
inference_provider: openrouter | not verified
model_id: deepseek/deepseek-v4-flash-0731 | qwen/qwen3.7-flash fallback | not verified
embedding_model_id: openai/text-embedding-3-small | not verified
embedding_dimensions: 1024 | not verified
```

## Verification ledger

| Ticket | Required proof | Result | Evidence reference | Status |
|---|---|---|---|---|
| AIR-277 | teach-back → gap → learner decision → restart → changed mission → artifact → forget |  |  | In Progress until recorded |
| AIR-278 | durable CockroachDB rows, DVI filters, restart, tombstones |  |  | In Progress until recorded |
| AIR-279 | OpenRouter chat, MCP/DVI retrieval, schema validation, safe trace |  |  | Blocked if key/probe unavailable |
| AIR-280 | S3 version IDs, checksums, lineage, failure separation |  |  | In Progress until recorded |
| AIR-281 | Browser widths, keyboard, no overflow/console errors, Whisper states |  |  | In Progress until recorded |
| AIR-282 | same-seed counterfactual and honest provider disclosure |  |  | In Progress until recorded |
| AIR-283 | CloudFormation validation/deployment and server-only secret handling |  |  | Reopen if contract changed; close with evidence |
| AIR-284 | OpenRouter chat/embedding probes and exact 1,024-vector validation |  |  | Blocked if key/probe unavailable |
| AIR-285 | CloudFront → API Gateway → Lambda → OpenRouter/CockroachDB/DVI/MCP/S3 |  |  | Blocked until live acceptance |

## Automated gates

```text
frontend_typecheck:
frontend_tests:
frontend_lint:
frontend_build:
no_useEffect_scan:
whisper_worker_bundle_check:
backend_tests:
backend_ruff:
git_diff_check:
cloudformation_validation:
```

## External probes

```text
openrouter_chat_result: pass | blocked | fail
openrouter_embedding_result: pass | blocked | fail
embedding_length:
cockroach_migration_result:
cockroach_restart_result:
dvi_filtered_retrieval_result:
managed_mcp_read_only_result:
s3_version_checksum_result:
signed_session_result:
failure_separation_result:
```

## Browser screenshots

Record the screenshot filenames or Browser evidence IDs, not secret-bearing
URLs:

```text
runtime_status:
mission_flow:
evidence_trace:
artifact_passport:
forget_counterfactual:
whisper_idle:
whisper_error_or_typed_fallback:
widths_checked: 320, 360, 768, 1024, 1280
console_errors:
horizontal_overflow:
```

## Blockers and decision

```text
known_blockers:
ticket_status_decision:
reviewer:
reviewed_at:
```

Unit tests, static template validation, mock/replay screenshots, and runtime
labels alone do not prove a real OpenRouter or AWS acceptance run. Tickets are
marked Done only after the corresponding non-secret external evidence exists.
