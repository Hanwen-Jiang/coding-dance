#!/usr/bin/env bash
# Only for this independent preview. Update host aliases when its ClusterIP services change.
set -euo pipefail
cd "$(dirname "$0")/../.."
namespace=coding-dance-preview
k() { kubectl --namespace "$namespace" "$@"; }
[[ "$(kubectl get namespace "$namespace" -o 'jsonpath={.metadata.labels.app\.kubernetes\.io/part-of}')" == codingdance-preview ]]
[[ "$(k get deployment preview-tunnel -o 'jsonpath={.status.readyReplicas}')" == 1 ]]
[[ "$(k get deployment preview-api -o 'jsonpath={.spec.template.spec.containers[0].env[?(@.name=="SYNC_GITHUB_API")].value}')" == http://preview-git:8080 ]]

primary=$(k get deployment preview-tunnel -o 'jsonpath={.spec.template.spec.nodeSelector.kubernetes\.io/hostname}')
secondary=$(k get deployment preview-postgres -o 'jsonpath={.spec.template.spec.nodeSelector.kubernetes\.io/hostname}')
[[ -n "$primary" && -n "$secondary" && "$primary" != "$secondary" ]]
args=(
  --phase 4 --edge-node "$primary" --data-node "$secondary"
  --origin https://step.codingdance-step-preview.pages.dev
  --api-image "$(k get deploy preview-api -o 'jsonpath={.spec.template.spec.containers[0].image}')"
  --connector-origins
)
for service in preview-api preview-git preview-grafana; do
  [[ "$(k get service "$service" -o 'jsonpath={.spec.type}')" == ClusterIP ]]
  args+=("$(k get service "$service" -o 'jsonpath={.spec.clusterIP}')")
done

apply_preview() {
  local part="$1"
  python3 deploy/preview/render.py "${args[@]}" --section "$part" | python3 -c '
import json,sys
doc=json.load(sys.stdin)
if sys.argv[1]=="data":
    doc["items"]=[r for r in doc["items"] if r["kind"]=="NetworkPolicy" and r["metadata"]["name"]=="private-egress"]
assert doc["items"] and all(obj["metadata"]["namespace"]=="coding-dance-preview" for obj in doc["items"])
print(json.dumps(doc))
' "$part" | k apply -f - "${apply_flags[@]}"
}

apply_flags=(--dry-run=server)
for part in data secondary monitor; do apply_preview "$part"; done
case "${1:-}" in
  --check) exit 0 ;;
  --apply) apply_flags=() ;;
  *) echo "Specify --check or --apply" >&2; exit 2 ;;
esac
apply_preview data
apply_preview secondary
k rollout status deploy/preview-tunnel-secondary --timeout=180s
apply_preview monitor

# ConfigMap projections update asynchronously. Signal the dedicated Prometheus only
# after its pod has received the dual-connector config and promtool has checked it.
for _ in {1..60}; do
  if k exec deploy/preview-prom -- sh -c 'grep -q StepEdgeUnavailable /cfg/alerts.yml && grep -q metrics-preview-tunnel-secondary /cfg/prometheus.yml'; then
    k exec deploy/preview-prom -- promtool check config /cfg/prometheus.yml
    k exec deploy/preview-prom -- sh -c 'kill -HUP 1'
    for _ in {1..36}; do
      if k exec -i deploy/preview-api -c preview-api -- python - 2 < deploy/preview/smoke-metrics.py; then
        exit 0
      fi
      sleep 5
    done
    break
  fi
  sleep 4
done
echo "Review Preview target discovery, Grafana provisioning and connector readiness" >&2
exit 1
