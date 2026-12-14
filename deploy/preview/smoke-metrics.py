"""Read the preview's internal targets and dashboard without exposing a metrics credential."""

import json
import os
import sys
from urllib.parse import urlencode
from urllib.request import urlopen

if os.environ.get("GITHUB_APP_CLIENT_ID") != "step-preview-only":
    raise SystemExit("Run from a preview API pod")


def read(url):
    with urlopen(url, timeout=10) as response:
        return json.load(response)


prom = "http://preview-prom:9090/api/v1/"
grafana = "http://preview-grafana:3000/api/"
targets = read(prom + "targets?state=active")["data"]["activeTargets"]
healthy = {
    job: sum(t["labels"]["job"] == job and t["health"] == "up" for t in targets)
    for job in ("gateway", "step", "tunnel")
}
expected_tunnels = int(sys.argv[1]) if len(sys.argv) == 2 else 1
assert expected_tunnels in (1, 2) and healthy == {"gateway": 2, "step": 2, "tunnel": expected_tunnels}, (
    healthy
)
connections = read(
    prom + "query?" + urlencode({"query": 'count(cloudflared_tunnel_ha_connections{job="tunnel"} > 0)'})
)["data"]["result"]
assert connections and int(connections[0]["value"][1]) == expected_tunnels
rules = [r for group in read(prom + "rules")["data"]["groups"] for r in group["rules"]]
assert len(rules) >= 6 and all(rule["health"] == "ok" and rule["state"] != "firing" for rule in rules)
assert read(grafana + "health")["database"] == "ok"
dashboard = read(grafana + "dashboards/uid/codingdance-step")["dashboard"]
assert len(dashboard["panels"]) >= 12
counts = read(
    grafana + "datasources/proxy/uid/cd-preview/api/v1/query?" + urlencode({"query": "sum by(job)(up)"})
)["data"]["result"]
assert {row["metric"]["job"]: int(row["value"][1]) for row in counts} == healthy
print(
    json.dumps(
        {
            "targets": healthy,
            "panels": len(dashboard["panels"]),
            "alerts": {r["name"]: r["state"] for r in rules},
        }
    )
)
