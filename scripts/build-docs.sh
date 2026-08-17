#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
cd "${REPO_ROOT}"

if command -v mkdocs >/dev/null; then
  mkdocs build --strict
elif command -v uvx >/dev/null; then
  uvx --from 'mkdocs>=1.6,<2' --with 'mkdocs-material>=9.6,<10' mkdocs build --strict
else
  echo "mkdocs is required. Install requirements-docs.txt or install uv." >&2
  exit 1
fi

echo "Built Orion documentation at ${REPO_ROOT}/dist/docs."
