# Infrastructure slice

This package is deliberately below the application service boundary. It owns
provider ports and adapters only:

- `cockroach/` contains psycopg connection handling, read-only preflight,
  fixed-dimension `VECTOR(n)` SQL, filtered cosine retrieval, and tombstoning.
- `migrations/` contains additive SQL only. The runner renders one validated
  integer placeholder, records checksums, has no down command, and requires an
  explicit apply flag.
- `mcp/` uses the official Python MCP SDK when installed and exposes only the
  allowlisted read-only retrieval tools. Missing SDK/configuration is an
  explicit unavailable error.
- `object_store/` provides the same versioned artifact port for in-memory
  tests, LocalStack, and Amazon S3. Uploads do not create buckets implicitly.
- `settings.py` keeps infrastructure provider configuration separate from the
  application settings model and returns only safe runtime labels.

No adapter calls a cloud provider at import time. Unit tests use the mock
object store and SQL inspection; CockroachDB, Managed MCP, LocalStack, and S3
checks must be enabled explicitly through a separate integration command.
