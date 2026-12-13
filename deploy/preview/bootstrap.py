"""Initialize a dedicated preview namespace. Secrets only go to kubectl on stdin."""

import argparse
import json
import os
import secrets
import subprocess
import tempfile
from pathlib import Path

NS = "coding-dance-preview"
LABEL = "codingdance-preview"
OWNER = "app.kubernetes.io/part-of"


def kubectl(*args, payload=None):
    res = subprocess.run(
        ["kubectl", *args],
        text=True,
        capture_output=True,
        check=False,
        input=json.dumps(payload) if payload is not None else None,
        timeout=45,
    )
    if res.returncode:
        raise RuntimeError(f"kubectl {args[0]} failed for {NS} (exit {res.returncode})")
    return res.stdout.strip()


def metadata(name):
    return {"namespace": NS, "name": name, "labels": {OWNER: LABEL}}


def create_secret(name, values, kind="Opaque"):
    kubectl(
        "create",
        "-f",
        "-",
        payload={
            "apiVersion": "v1",
            "kind": "Secret",
            "metadata": metadata(name),
            "type": kind,
            "stringData": values,
        },
    )
    print("Created", name, flush=True)


def certificate(root, dns):
    key = root / "tls.key"
    cert = root / "tls.crt"
    subprocess.run(
        [
            "openssl",
            "req",
            "-x509",
            "-newkey",
            "rsa:3072",
            "-nodes",
            "-days",
            "90",
            "-subj",
            f"/CN={dns}",
            "-addext",
            f"subjectAltName=DNS:{dns},DNS:{dns}.cluster.local,DNS:{dns.split('.')[0]}",
            "-keyout",
            str(key),
            "-out",
            str(cert),
        ],
        check=True,
        capture_output=True,
        timeout=20,
    )
    return cert.read_text(), key.read_text()


def ensure_namespace():
    info = kubectl("get", "namespace", NS, "--ignore-not-found", "-o", "json")
    if not info:
        kubectl(
            "create",
            "-f",
            "-",
            payload={
                "apiVersion": "v1",
                "kind": "Namespace",
                "metadata": {
                    "name": NS,
                    "labels": {OWNER: LABEL, "pod-security.kubernetes.io/enforce": "baseline"},
                },
            },
        )
    elif json.loads(info)["metadata"].get("labels", {}).get(OWNER) != LABEL:
        raise RuntimeError("Will not take ownership of an existing namespace")


def initialize():
    os.umask(0o077)
    ensure_namespace()
    expected = {
        "preview-postgres",
        "preview-valkey",
        "preview-api",
        "preview-events",
        "step-ai-runtime",
        "step-ai-migration",
        "step-ai-tls",
        "preview-metrics",
    }
    existing = {
        name.split("/", 1)[1]
        for name in kubectl("-n", NS, "get", "secrets", "-l", f"{OWNER}={LABEL}", "-o", "name").splitlines()
    }

    def token():
        return secrets.token_hex(32)

    if "preview-oauth-fixture" not in existing:
        create_secret("preview-oauth-fixture", {"GITHUB_APP_CLIENT_SECRET": token(), "DEMO_TOKEN": token()})
    if expected <= existing:
        print("Preview initialized. Keeping all existing credentials.")
        return
    if existing & expected:
        raise RuntimeError("Incomplete bootstrap. Recover the missing preview credentials before continuing.")
    admin, go, ai, redis, rpc, metrics = [token() for _ in range(6)]
    go_url = f"postgres://business:{go}@preview-postgres:5432/business?sslmode=disable"

    def db(role, password):
        return f"postgres://{role}:{password}@preview-postgres:5432/coach?sslmode=disable"

    with tempfile.TemporaryDirectory() as tmp:
        cert, key = certificate(Path(tmp), f"preview-step-ai.{NS}.svc")
    create_secret(
        "preview-postgres", {"POSTGRES_PASSWORD": admin, "BUSINESS_PASSWORD": go, "COACH_PASSWORD": ai}
    )
    create_secret("preview-valkey", {"REDIS_PASSWORD": redis})
    create_secret(
        "preview-api",
        {
            "SESSION_SECRET": token(),
            "STEP_MEMORY_KEY": token(),
            "DATABASE_URL": go_url,
            "STEP_SERVICE_TOKEN": rpc,
            "REDIS_PASSWORD": redis,
        },
    )
    create_secret("preview-events", {"DATABASE_URL": go_url})
    create_secret(
        "step-ai-runtime",
        {"STEP_DATABASE_URL": db("coach", ai), "STEP_SERVICE_TOKEN": rpc, "STEP_METRICS_TOKEN": metrics},
    )
    create_secret(
        "step-ai-migration", {"STEP_DATABASE_URL": db("postgres", admin), "STEP_RUNTIME_DB_ROLE": "coach"}
    )
    create_secret("step-ai-tls", {"tls.crt": cert, "tls.key": key}, "kubernetes.io/tls")
    create_secret("preview-metrics", {"token": metrics})
    kubectl(
        "create",
        "-f",
        "-",
        payload={
            "apiVersion": "v1",
            "kind": "ConfigMap",
            "metadata": metadata("step-roots"),
            "data": {"ca.crt": cert},
        },
    )
    print("Preview TLS installed for 90 days. Rotate before expiry.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--initialize-isolated-preview", action="store_true", required=True)
    parser.parse_args()
    initialize()
