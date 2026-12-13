#!/usr/bin/env bash
# Run from the checkout root. Defaults match deploy/local/compose.yaml and bind only to loopback.
set -euo pipefail
cd "$(dirname "$0")/../.."
export DATABASE_URL="${DATABASE_URL:-postgres://step:local-development-only@127.0.0.1:55432/step?sslmode=disable}"
export REDIS_ADDR="${REDIS_ADDR:-127.0.0.1:56379}"
export KAFKA_BROKERS="${KAFKA_BROKERS:-127.0.0.1:59092}"
export KAFKA_TOPIC="${KAFKA_TOPIC:-codingdance.learning.v1}"
export SITE_ORIGINS="${SITE_ORIGINS:-http://127.0.0.1:8788,http://localhost:8788}"
export API_HOST=127.0.0.1
export API_PORT="${API_PORT:-8798}"
case "${1:-}" in
  preview) shift; exec python3 tools/dev/step-preview.py "$@" ;;
  up)
    docker compose -f deploy/local/compose.yaml up -d --wait postgres redis kafka
    docker compose -f deploy/local/compose.yaml run --rm init-topic
    ;;
  ai-containers)
    docker compose -f deploy/local/compose.yaml --profile ai build step-init
    docker compose -f deploy/local/compose.yaml --profile ai up -d --no-build --wait step-ai step-sampler
    ;;
  down) docker compose -f deploy/local/compose.yaml --profile ai down ;;
  ai-init|ai|ai-consumer|ai-prune)
    export STEP_DATABASE_URL="${STEP_DATABASE_URL:-$DATABASE_URL}"
    export STEP_KAFKA_BROKERS="${STEP_KAFKA_BROKERS:-$KAFKA_BROKERS}"
    case "$1" in
      ai-init) task=bootstrap ;;
      ai) task=serve ;;
      ai-consumer) task=consume ;;
      ai-prune) task=prune ;;
    esac
    cd services/coach
    exec uv run --frozen --no-dev python -m step_ai "$task"
    ;;
  api|api-ai|api-containers)
    if [[ "$1" != "api" ]]; then
      if [[ "$1" == "api-containers" ]]; then
        export STEP_SERVICE_TOKEN=local-development-step-token-only
      fi
      export STEP_GRPC_ADDR="${STEP_GRPC_ADDR:-127.0.0.1:8811}"
      # Stable only for a local development profile. Deployed services supply their own secret.
      export STEP_MEMORY_KEY="${STEP_MEMORY_KEY:-local-only-study-profile-key-not-for-deployment}"
    fi
    export SESSION_SECRET="${SESSION_SECRET:-$(openssl rand -hex 32)}"
    export LEARNING_EVENTS="${LEARNING_EVENTS:-1}"
    exec go run ./cmd/cd-api
    ;;
  events) exec go run ./cmd/cd-events ;;
  report) exec go run ./cmd/cd-events -report -days "${2:-7}" ;;
  web)
    unset DATABASE_URL REDIS_ADDR REDIS_PASSWORD REDIS_USERNAME VALKEY_PASSWORD VALKEY_USERNAME KAFKA_BROKERS SESSION_SECRET
    unset REDIS_CA_FILE KAFKA_CA_FILE STEP_KAFKA_CA_FILE STEP_KAFKA_BROKERS
    unset STEP_DATABASE_URL STEP_GRPC_ADDR STEP_SERVICE_TOKEN STEP_METRICS_TOKEN STEP_MEMORY_KEY STEP_MODEL_KEY
    unset STEP_TLS_KEY_FILE STEP_TLS_CERT_FILE STEP_GRPC_CA_FILE STEP_MODEL_BASE_URL STEP_MODEL
    cd site
    export CD_LOCAL_API="http://127.0.0.1:$API_PORT"
    exec npm run preview:local
    ;;
  test)
    # Only dedicated test overrides are accepted: never default to a user's production DATABASE_URL.
    export TEST_DATABASE_URL="${TEST_DATABASE_URL:-postgres://step:local-development-only@127.0.0.1:55432/step?sslmode=disable}"
    export TEST_REDIS_ADDR="${TEST_REDIS_ADDR:-127.0.0.1:56379}"
    export TEST_KAFKA_BROKERS="${TEST_KAFKA_BROKERS:-127.0.0.1:59092}"
    export TEST_KAFKA_TOPIC="${TEST_KAFKA_TOPIC:-codingdance.test.v1}"
    if [[ "$TEST_KAFKA_BROKERS" == "127.0.0.1:59092" ]]; then
      docker compose -f deploy/local/compose.yaml run --rm init-topic --bootstrap-server kafka:19092 --create --if-not-exists --topic "$TEST_KAFKA_TOPIC" --partitions 3 --replication-factor 1
    fi
    exec go test -race -count=1 ./internal/api ./internal/learning ./internal/stream
    ;;
  *) echo "usage: $0 {preview|up|api|api-ai|api-containers|ai-containers|ai-init|ai|ai-consumer|ai-prune|events|report|web|test|down}" >&2; exit 2 ;;
esac
