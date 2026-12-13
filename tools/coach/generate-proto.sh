#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
# Pin the Go plugins separately from the application's runtime dependencies.
# The Python toolchain and bundled protoc are versioned in services/coach/uv.lock.
bindir="$(mktemp -d)"
trap 'find "$bindir" -maxdepth 1 -type f -delete; rmdir "$bindir"' EXIT
export GOBIN="$bindir"
go install google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.12
go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.6.1
export PATH="$bindir:$PATH"
module=github.com/Hanwen-Jiang/coding-dance
uv run --project services/coach --frozen python -m grpc_tools.protoc \
  -Istep_ai/v1=contracts/step/v1 \
  --go_out=. --go_opt=module="$module" \
  --go-grpc_out=. --go-grpc_opt=module="$module" \
  --python_out=services/coach --grpc_python_out=services/coach \
  step_ai/v1/coach.proto
