"""Preview-only DNS discovery, Prometheus rules and a provisioned, read-only Grafana."""

import json
from pathlib import Path

from bootstrap import NS

RULES = """
groups:
  - name: codingdance-preview
    rules:
      - alert: StepTargetMissing
        expr: (sum(up{job="step"}) or vector(0)) < 2
        for: 2m
        labels: {severity: warning}
        annotations: {summary: "Fewer than two Step targets are healthy"}
      - alert: GoTargetMissing
        expr: (sum(up{job="gateway"}) or vector(0)) < 2
        for: 2m
        labels: {severity: warning}
        annotations: {summary: "Fewer than two gateway targets are healthy"}
      - alert: StepStorageErrors
        expr: sum(increase(step_persistence_errors_total[5m])) > 2
        for: 2m
        labels: {severity: warning}
        annotations: {summary: "Step is unable to persist or retrieve records"}
      - alert: StepPendingWrites
        expr: max(cd_api_outbox_pending) > 5
        for: 5m
        labels: {severity: warning}
        annotations: {summary: "Preview Git write-back backlog is growing"}
"""


def build(add, svc, deploy, mount, resources, env, pvc, http, *, dual_edge=False):
    # Headless names allow a single Prometheus replica to collect each pod separately.
    for name, selector, port in [
        ("metrics-api", {"app": "preview-api"}, 8788),
        (
            "metrics-step",
            {"app.kubernetes.io/component": "server", "app.kubernetes.io/instance": "preview"},
            8810,
        ),
    ]:
        add(
            "Service",
            name,
            {
                "clusterIP": "None",
                "selector": selector,
                "ports": [{"name": "metrics", "port": port, "targetPort": port}],
            },
        )
    config = {
        "global": {"scrape_interval": "15s", "scrape_timeout": "6s", "evaluation_interval": "15s"},
        "rule_files": ["/cfg/alerts.yml"],
        "scrape_configs": [
            {
                "job_name": "gateway",
                "dns_sd_configs": [
                    {
                        "names": [f"metrics-api.{NS}.svc.cluster.local"],
                        "port": 8788,
                        "type": "A",
                        "refresh_interval": "15s",
                    }
                ],
            },
            {
                "job_name": "step",
                "scheme": "https",
                "authorization": {"credentials_file": "/auth/token"},
                "tls_config": {"ca_file": "/roots/ca.crt", "server_name": f"preview-step-ai.{NS}.svc"},
                "dns_sd_configs": [
                    {
                        "names": [f"metrics-step.{NS}.svc.cluster.local"],
                        "port": 8810,
                        "type": "A",
                        "refresh_interval": "15s",
                    }
                ],
            },
        ],
    }
    edge_apps = ["preview-tunnel"]
    if dual_edge:
        edge_apps.append("preview-tunnel-secondary")
    edge_targets = []
    for app in edge_apps:
        name = "metrics-" + app
        add(
            "Service",
            name,
            {
                "clusterIP": "None",
                "selector": {"app": app},
                "ports": [{"name": "metrics", "port": 2000, "targetPort": 2000}],
            },
        )
        edge_targets.append(
            {"targets": [f"{name}.{NS}.svc.cluster.local:2000"], "labels": {"connector": app}}
        )
    config["scrape_configs"].append({"job_name": "tunnel", "static_configs": edge_targets})
    alerts = (
        RULES
        + """
      - alert: StepEdgeDegraded
        expr: (count(cloudflared_tunnel_ha_connections{job="tunnel"} > 0) or vector(0)) < EXPECTED
        for: 90s
        labels: {severity: warning}
        annotations: {summary: "One or more preview connectors have no active edge connection"}
      - alert: StepEdgeUnavailable
        expr: (sum(cloudflared_tunnel_ha_connections{job="tunnel"}) or vector(0)) < 1
        for: 30s
        labels: {severity: critical}
        annotations: {summary: "No connected preview edge remains"}
""".replace("EXPECTED", str(len(edge_apps)))
    )
    add("ConfigMap", "preview-prom-config", data={"prometheus.yml": json.dumps(config), "alerts.yml": alerts})
    svc("preview-prom", 9090)
    pvc("preview-prom-data", "3Gi")
    c, p = deploy(
        "preview-prom",
        "prom/prometheus:v3.5.0",
        resources("100m", "160Mi", "1", "512Mi"),
        args=[
            "--config.file=/cfg/prometheus.yml",
            "--storage.tsdb.path=/prometheus/data",
            "--storage.tsdb.retention.time=7d",
            "--storage.tsdb.retention.size=2GB",
            "--query.max-concurrency=4",
        ],
        probe=http("/-/ready", 9090),
        run_as=65534,
    )
    p["securityContext"]["fsGroup"] = 65534
    mount(c, p, "preview-prom-config", "/cfg")
    mount(c, p, "preview-metrics", "/auth", "secret")
    mount(c, p, "step-roots", "/roots")
    mount(c, p, "preview-prom-data", "/prometheus", "persistentVolumeClaim")
    grafana = "preview-grafana"
    source = {
        "apiVersion": 1,
        "datasources": [
            {
                "name": "CodingDance Preview",
                "uid": "cd-preview",
                "type": "prometheus",
                "url": "http://preview-prom:9090",
                "access": "proxy",
                "isDefault": True,
                "editable": False,
                "jsonData": {"timeInterval": "15s", "httpMethod": "POST"},
            }
        ],
    }
    provider = {
        "apiVersion": 1,
        "providers": [
            {
                "name": "codingdance-preview",
                "folder": "CodingDance",
                "type": "file",
                "allowUiUpdates": False,
                "disableDeletion": True,
                "options": {"path": "/dashboards"},
            }
        ],
    }
    dashboard = json.loads((Path(__file__).resolve().parents[1] / "observability/step.json").read_text())
    dashboard["title"] = "CodingDance · 小步预览环境"
    dashboard["editable"] = False
    dashboard["templating"]["list"] = []
    for panel in dashboard["panels"]:
        panel["datasource"]["uid"] = "cd-preview"
        for target in panel["targets"]:
            target["datasource"]["uid"] = "cd-preview"
    for idx, job, title in ((9, "gateway", "Go 服务副本"), (10, "step", "小步服务副本")):
        dashboard["panels"].append(
            {
                "id": idx,
                "title": title,
                "type": "stat",
                "gridPos": {"x": 12 * ((idx - 1) % 2), "y": 32, "w": 12, "h": 4},
                "datasource": {"uid": "cd-preview", "type": "prometheus"},
                "targets": [
                    {"refId": "A", "expr": 'sum(up{job="' + job + '"}) or vector(0)', "instant": True}
                ],
                "fieldConfig": {
                    "defaults": {
                        "thresholds": {
                            "mode": "absolute",
                            "steps": [
                                {"color": "red", "value": None},
                                {"color": "yellow", "value": 1},
                                {"color": "green", "value": 2},
                            ],
                        }
                    },
                    "overrides": [],
                },
            }
        )
    for idx, title, expr in [
        (11, "入口连接数", 'cloudflared_tunnel_ha_connections{job="tunnel"}'),
        (12, "入口请求失败 · 5 分钟", 'increase(cloudflared_tunnel_request_errors{job="tunnel"}[5m])'),
    ]:
        dashboard["panels"].append(
            {
                "id": idx,
                "title": title,
                "type": "timeseries",
                "gridPos": {"x": 12 * ((idx - 1) % 2), "y": 36, "w": 12, "h": 8},
                "datasource": {"uid": "cd-preview", "type": "prometheus"},
                "targets": [{"refId": "A", "expr": expr, "legendFormat": "{{connector}}"}],
                "fieldConfig": {"defaults": {"min": 0, "unit": "short"}, "overrides": []},
            }
        )
    add("ConfigMap", "preview-datasource", data={"preview.yaml": json.dumps(source)})
    add("ConfigMap", "preview-provision", data={"preview.yaml": json.dumps(provider)})
    add("ConfigMap", "preview-dashboard", data={"step.json": json.dumps(dashboard, ensure_ascii=False)})
    svc(grafana, 3000)
    c, p = deploy(
        grafana,
        "grafana/grafana:12.3.0",
        resources("75m", "160Mi", "1", "512Mi"),
        run_as=472,
        envs=env(
            GF_ANALYTICS_REPORTING_ENABLED="false",
            GF_ANALYTICS_CHECK_FOR_UPDATES="false",
            GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES="false",
            GF_PLUGINS_PREINSTALL_DISABLED="true",
            GF_SECURITY_DISABLE_INITIAL_ADMIN_CREATION="true",
            GF_AUTH_ANONYMOUS_ENABLED="true",
            GF_AUTH_ANONYMOUS_ORG_ROLE="Viewer",
            GF_AUTH_BASIC_ENABLED="false",
            GF_AUTH_DISABLE_LOGIN_FORM="true",
            GF_USERS_ALLOW_SIGN_UP="false",
            GF_USERS_ALLOW_ORG_CREATE="false",
            GF_EXPLORE_ENABLED="false",
            GF_SERVER_ROOT_URL="https://step-metrics-preview.codingdance.cn/",
            GF_DASHBOARDS_DEFAULT_HOME_DASHBOARD_PATH="/dashboards/step.json",
            GF_LOG_LEVEL="warn",
        ),
        probe=http("/api/health", 3000),
    )
    p["securityContext"]["fsGroup"] = 472
    mount(c, p, "preview-datasource", "/etc/grafana/provisioning/datasources")
    mount(c, p, "preview-provision", "/etc/grafana/provisioning/dashboards")
    mount(c, p, "preview-dashboard", "/dashboards")
    mount(c, p, "grafana-state", "/var/lib/grafana", "emptyDir")
