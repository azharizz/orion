# Orion AWS acceptance record — 2026-08-15 (historical Bedrock/Nova run)

This record contains non-secret deployment evidence captured from the Orion
checkout before the OpenRouter cutover. It does not contain database URLs, MCP
tokens, session tokens, AWS credentials, or learner audio. It must not be used
as evidence that the current OpenRouter deployment is live.

## Deployed boundary

| Item | Observed value |
|---|---|
| AWS profile | `admin-azhar-freetrial` |
| Region | `us-east-1` |
| Application stack | `orion-production` — `UPDATE_COMPLETE` |
| CloudFront | `https://d35b4jhpypc315.cloudfront.net` |
| HTTP API | `https://crlbojybx4.execute-api.us-east-1.amazonaws.com` |
| Frontend bucket | `orion-production-frontendbucket-4bwa17fnqpfv` |
| Artifact bucket | `orion-production-artifactbucket-8zpjmnxnvplo` |
| Lambda | `Orion-production-api`, Python 3.11, `x86_64` |
| Runtime alternative | `bedrock-runtime` — `NOVA MICRO ALTERNATIVE` |
| LLM model | `amazon.nova-micro-v1:0` |
| Embedding model | `amazon.titan-embed-text-v2:0`, `1024` dimensions |

The Lambda package includes the `live` backend dependencies, including
`psycopg`, boto3, MCP, and the Cockroach Cloud public CA bundle. The package is
uploaded to the private, versioned bootstrap bucket and referenced by S3
VersionId in CloudFormation. The stack sets `PGSSLROOTCERT` to the bundled
certificate and retains `sslmode=verify-full`.

## Acceptance results

| Probe | Result |
|---|---|
| CloudFormation template validation | Passed |
| `/healthz` through API Gateway | `200` |
| `/readyz` through API Gateway | `200` |
| `/api/v1/runtime` | `live`, configured Cockroach/vector/MCP/S3 labels, signed sessions, Nova label; not a provider-success probe |
| `POST /api/v1/sessions` | `200`; opaque session grant issued |
| Authenticated snapshot | `200`; durable CockroachDB Cloud read succeeded |
| Missing/forged session token | `401`; no cross-session access |
| CloudFront CORS preflight | `200`; exact CloudFront origin returned |
| CloudFront browser | Loaded the deployed UI; no mock/replay fallback after live Nova failure |
| Browser responsive widths | `320`, `768`, `1280`; document/body scroll width matched viewport |
| Browser console | No error or warning entries during the deployed failure-state run |
| Frontend gates | 19 files / 110 tests passed; typecheck, lint, UI contracts, build passed |
| Backend gates | 69 passed / 9 provider-gated skipped; Ruff passed |
| `useEffect` scan | No matches in `src` |

## Explicit provider blockers

- Required Luna Mantle probe: HTTP `401 access_denied` for the AWS account.
- Titan V2 probe: HTTP `429` throttling.
- Nova Micro alternative probe: HTTP `429` throttling; the deployed UI showed
  the explicit live error and did not use mock or replay data.
- Because a successful live inference has not completed, the final live
  teach-back → DVI retrieval → S3 artifact lineage flow remains open. Luna
  tickets must not be marked Done from this record.

## Reproduction commands

```bash
AWS_PROFILE=admin-azhar-freetrial AWS_REGION=us-east-1 \
aws cloudformation describe-stacks \
  --stack-name orion-production \
  --query 'Stacks[0].[StackStatus,Outputs]' \
  --output json

AWS_PROFILE=admin-azhar-freetrial AWS_REGION=us-east-1 \
aws lambda get-function-configuration \
  --function-name Orion-production-api \
  --query '{Architectures:Architectures,Runtime:Runtime,Handler:Handler}' \
  --output json
```

These commands intentionally omit secret values. Keep the CloudFormation
stack deployed for manual testing; do not run teardown as part of acceptance.
