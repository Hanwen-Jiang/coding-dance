"""Check the four-stage manifest generator offline, without kubeconfig or cloud access."""

import json
import subprocess
import sys
from pathlib import Path

from bootstrap import NS

ROOT = Path(__file__).resolve().parents[2]


def render(phase):
    rendered = subprocess.check_output(
        [
            sys.executable,
            str(ROOT / "deploy/preview/render.py"),
            "--phase",
            str(phase),
            "--data-node",
            "data-node",
            "--edge-node",
            "edge-node",
            "--api-image",
            "example.invalid/api:preview",
            "--origin",
            "https://step.codingdance-step-preview.pages.dev",
            "--replicas",
            "2" if phase == 4 else "1",
            *(["--connector-origins", "10.10.0.1", "10.10.0.2", "10.10.0.3"] if phase == 4 else []),
        ],
        text=True,
    )
    objects = json.loads(rendered)["items"]
    result = {(r["kind"], r["metadata"]["name"]): r for r in objects}
    assert len(result) == len(objects)
    assert all(r["metadata"]["namespace"] == NS for r in objects)
    assert not any(
        k in ("Secret", "Ingress", "Node", "Namespace", "ClusterRole", "ClusterRoleBinding")
        for k, _ in result
    )
    for (kind, name), obj in result.items():
        if kind == "Service":
            assert obj["spec"].get("type", "ClusterIP") == "ClusterIP"
            assert not any("nodePort" in p for p in obj["spec"]["ports"])
        if kind == "Deployment":
            spec = obj["spec"]["template"]["spec"]
            assert not spec["automountServiceAccountToken"]
            assert not spec.get("hostNetwork")
            assert all("hostPath" not in m for m in spec.get("volumes", []))
            if name not in ("preview-api", "preview-tunnel"):
                assert spec["nodeSelector"]["kubernetes.io/hostname"] == "data-node"
    return result


def main():
    for phase in range(1, 5):
        objects = render(phase)
        assert ("NetworkPolicy", "private-egress") in objects
        assert ("NetworkPolicy", "namespace-only") in objects
        for name, start in {
            "preview-postgres": 1,
            "preview-valkey": 1,
            "preview-api": 1,
            "preview-tunnel": 1,
            "preview-git": 2,
            "preview-kafka": 3,
            "preview-events": 3,
            "preview-prom": 4,
            "preview-grafana": 4,
        }.items():
            assert (("Deployment", name) in objects) == (phase >= start)
        api = objects["Deployment", "preview-api"]["spec"]
        pod = api["template"]["spec"]
        env = {v["name"]: v.get("value") for v in pod["containers"][0]["env"]}
        assert not any(k.startswith("STEP_MODEL") for k in env)
        assert env["SYNC_GITHUB_API"] == env["GITHUB_OAUTH_BASE"] == "http://preview-git:8080"
        assert env["LEARNING_EVENTS"] == str(int(phase >= 3))
        assert pod["topologySpreadConstraints"][0]["matchLabelKeys"] == ["pod-template-hash"]
        assert api["strategy"]["rollingUpdate"]["maxUnavailable"] == 0
        assert api["replicas"] == (2 if phase == 4 else 1)
        if phase == 4:
            assert ("PodDisruptionBudget", "preview-api") in objects
            extra = objects["Deployment", "preview-tunnel-secondary"]["spec"]["template"]["spec"]
            assert extra["dnsPolicy"] == "Default" and len(extra["hostAliases"]) == 3
            assert (
                objects["Deployment", "preview-tunnel"]["spec"]["template"]["spec"]["nodeSelector"]
                != extra["nodeSelector"]
            )
            dash = json.loads(objects["ConfigMap", "preview-dashboard"]["data"]["step.json"])
            assert len(dash["panels"]) == 12 and not dash["editable"]
            assert (
                len(
                    json.loads(objects["ConfigMap", "preview-prom-config"]["data"]["prometheus.yml"])[
                        "scrape_configs"
                    ]
                )
                == 3
            )
            assert ("Service", "metrics-preview-tunnel-secondary") in objects
        print("Stage", phase, "validated", len(objects), "namespace-scoped resources")


if __name__ == "__main__":
    main()
