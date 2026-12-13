#!/usr/bin/env bash
# Explicitly scoped to the isolated demo. Run from the checkout root on the cluster control plane.
set -euo pipefail
namespace=coding-dance-preview
k() { kubectl --namespace "$namespace" "$@"; }
[[ "$(kubectl get namespace "$namespace" -o 'jsonpath={.metadata.labels.app\.kubernetes\.io/part-of}')" == codingdance-preview ]]
[[ "$(k get deploy preview-api -o 'jsonpath={.spec.template.spec.containers[0].env[?(@.name=="SYNC_GITHUB_API")].value}')" == http://preview-git:8080 ]]
sql() { k exec deploy/preview-postgres -- psql -U postgres -d "$1" -v ON_ERROR_STOP=1 -AtXc "$2"; }
check_demo() { k exec -i deploy/preview-api -c preview-api -- python - "$1" < deploy/preview/verify.py; }

case "${1:-}" in
  broker)
    [[ "$(k get deploy preview-kafka -o 'jsonpath={.spec.replicas}')" == 1 ]]
    [[ "$(k get pvc preview-kafka-data -o 'jsonpath={.status.phase}')" == Bound ]]
    [[ "$(sql business "SELECT count(*) FROM learning_outbox WHERE sent_at IS NULL")" == 0 ]]
    before=$(sql business "SELECT count(*) FROM learning_outbox WHERE payload->>'kind'='practice.run'")
    project=$(sql coach 'SELECT COALESCE(sum(events),0) FROM step_ai.activity')
    [[ "$before" == "$project" ]]
    restore_broker() { k scale deploy/preview-kafka --replicas=1; k rollout status deploy/preview-kafka --timeout=180s; }
    trap restore_broker EXIT
    k scale deploy/preview-kafka --replicas=0
    k wait --for=delete pod -l app=preview-kafka --timeout=90s
    check_demo progress
    pending=$(sql business "SELECT count(*) FROM learning_outbox WHERE sent_at IS NULL AND payload->>'kind'='practice.run'")
    echo "Practice events before outage $before, pending during outage $pending"
    [[ "$pending" == 1 ]]
    restore_broker
    trap - EXIT
    for _ in {1..60}; do
      pending=$(sql business "SELECT count(*) FROM learning_outbox WHERE sent_at IS NULL")
      daily=$(sql business "SELECT COALESCE(sum(events),0) FROM learning_daily WHERE kind='practice.run'")
      consumed=$(sql coach "SELECT COALESCE(sum(events),0) FROM step_ai.activity")
      if [[ "$pending" == 0 && "$daily" == "$((before+1))" && "$consumed" == "$daily" ]]; then
        echo "Recovered. Go daily $daily, Python activity $consumed, pending $pending."
        check_demo recover
        exit 0
      fi
      sleep 2
    done
    echo "Projection timed out" >&2
    exit 1
    ;;
  restore)
    # Back up data inside the database pod's ephemeral filesystem. Neither backup nor private data leaves it.
    k exec -i deploy/preview-postgres -- sh -s <<'RESTORE'
set -eu
umask 077
work=$(mktemp -d)
cleanup() {
  for db in business coach; do
    if test -f "$work/$db.created"; then dropdb -U postgres --if-exists "rehearsal_${db}_$$"; fi
    if test -f "$work/$db.dump"; then unlink "$work/$db.dump"; fi
    if test -f "$work/$db.created"; then unlink "$work/$db.created"; fi
  done
  rmdir "$work"
}
trap cleanup EXIT
for db in business coach; do
  target="rehearsal_${db}_$$"
  pg_dump -U postgres --format=custom --no-owner --no-acl "$db" > "$work/$db.dump"
  createdb -U postgres "$target"
  touch "$work/$db.created"
  pg_restore -U postgres --no-owner --no-acl --exit-on-error --dbname="$target" "$work/$db.dump"
  if test "$db" = business; then
    query="SELECT (SELECT count(*) FROM problem_progress),(SELECT count(*) FROM practice_attempts),(SELECT count(*) FROM practice_drafts),(SELECT count(*) FROM user_solutions),(SELECT count(*) FROM learning_receipts)"
  else
    query="SELECT (SELECT count(*) FROM step_ai.catalog),(SELECT count(*) FROM step_ai.review),(SELECT count(*) FROM step_ai.activity),(SELECT count(*) FROM step_ai.result)"
  fi
  source_rows=$(psql -U postgres -d "$db" -AtXc "$query")
  recovered=$(psql -U postgres -d "$target" -AtXc "$query")
  test -n "$source_rows" && test "$source_rows" = "$recovered"
  echo "$db restore counts verified $recovered"
done
RESTORE
    ;;
  rollout)
    [[ "$(k get deployment preview-api -o 'jsonpath={.status.readyReplicas}')" == 2 ]]
    [[ "$(k get deployment preview-step-ai -o 'jsonpath={.status.readyReplicas}')" == 2 ]]
    k exec -i deploy/preview-git -- python - <<'PY' &
import json,os,urllib.request,time
from collections import Counter
checks=Counter()
timings=[]
for n in range(24):
    start=time.monotonic()
    try:
        req=urllib.request.Request('http://preview-api:8788/api/companion/hint-reveal',data=json.dumps(
            {"user_consented":True,"consent_mode":"on_demand","problem_id":"1","locale":"zh","hint_level":"L2","intent":"hint"}
        ).encode(),headers={"Content-Type":"application/json","Origin":os.environ["PREVIEW_ORIGIN"]})
        with urllib.request.urlopen(req,timeout=4) as res:
            data=json.load(res)
            checks[data.get("source","unknown")]+=1
            timings.append(round((time.monotonic()-start)*1000,1))
    except Exception as exc:
        detail=getattr(exc, "code", type(getattr(exc,"reason",exc)).__name__)
        print("Transport issue at sample",n+1,detail,flush=True)
        checks[type(exc).__name__]+=1
    time.sleep(2.5)
print("Rolling update outcomes",dict(checks),"max client ms",max(timings,default=0))
assert checks["step_rules"]==24
PY
    probe=$!
    k rollout restart deployment/preview-api
    k rollout status deployment/preview-api --timeout=150s
    k rollout restart deployment/preview-step-ai
    k rollout status deployment/preview-step-ai --timeout=150s
    wait "$probe"
    for selector in app=preview-api app.kubernetes.io/component=server; do
      nodes=$(k get pods -l "$selector" -o json | python3 -c 'import sys,json; print(len({pod["spec"]["nodeName"] for pod in json.load(sys.stdin)["items"] if "deletionTimestamp" not in pod["metadata"] and any(c["type"]=="Ready" and c["status"]=="True" for c in pod["status"]["conditions"])}))')
      echo "$selector ready on $nodes distinct nodes"
      [[ "$nodes" == 2 ]]
    done
    check_demo recover
    ;;
  *) echo "Use broker, restore or rollout" >&2; exit 2 ;;
esac
