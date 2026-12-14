"""Render isolated, synthetic-only Preview resources as a Kubernetes List."""

import argparse
import ipaddress
import json
from pathlib import Path

from bootstrap import LABEL, NS, OWNER, metadata

HERE = Path(__file__).resolve().parent
items = []


def add(kind, name, spec=None, **extra):
    api = {"Deployment": "apps/v1", "NetworkPolicy": "networking.k8s.io/v1", "Job": "batch/v1"}.get(
        kind, "v1"
    )
    obj = {"apiVersion": api, "kind": kind, "metadata": metadata(name), **extra}
    if kind == "PodDisruptionBudget":
        obj["apiVersion"] = "policy/v1"
    if spec is not None:
        obj["spec"] = spec
    items.append(obj)
    return obj


def env(**values):
    return [{"name": k, "value": str(v)} for k, v in values.items()]


def resources(cpu, mem, limit, maximum):
    return {"requests": {"cpu": cpu, "memory": mem}, "limits": {"cpu": limit, "memory": maximum}}


def svc(name, port, selector=None):
    return add(
        "Service",
        name,
        {
            "selector": {"app": selector or name},
            "ports": [{"name": "service", "port": port, "targetPort": port}],
        },
    )


def pvc(name, size):
    add(
        "PersistentVolumeClaim",
        name,
        {
            "accessModes": ["ReadWriteOnce"],
            "storageClassName": "local-path",
            "resources": {"requests": {"storage": size}},
        },
    )


def mount(container, pod, name, where, typ="configMap", source=None):
    source = source or name
    args = {"secret": "secretName", "configMap": "name", "persistentVolumeClaim": "claimName"}
    pod.setdefault("volumes", []).append({"name": name, typ: ({args[typ]: source} if typ in args else {})})
    container.setdefault("volumeMounts", []).append(
        {"name": name, "mountPath": where, "readOnly": typ in ("configMap", "secret")}
    )


def deploy(
    name,
    image,
    limits,
    *,
    replicas=1,
    spot=True,
    envs=None,
    secret=None,
    command=None,
    args=None,
    run_as=None,
    probe=None,
):
    container = {
        "name": name,
        "image": image,
        "imagePullPolicy": "IfNotPresent",
        "resources": limits,
        "securityContext": {"allowPrivilegeEscalation": False},
        "env": envs or [],
    }
    if command:
        container["command"] = command
    if args:
        container["args"] = args
    if secret:
        container["envFrom"] = [{"secretRef": {"name": secret}}]
    if run_as:
        container["securityContext"].update(
            runAsUser=run_as, runAsNonRoot=True, capabilities={"drop": ["ALL"]}
        )
    if probe:
        container["readinessProbe"] = {
            **probe,
            "periodSeconds": 5,
            "timeoutSeconds": 3,
            "failureThreshold": 5,
        }
    pod = {
        "containers": [container],
        "automountServiceAccountToken": False,
        "securityContext": {"seccompProfile": {"type": "RuntimeDefault"}},
    }
    if spot:
        pod["nodeSelector"] = {"kubernetes.io/hostname": options.data_node}
    else:
        pod["topologySpreadConstraints"] = [
            {
                "maxSkew": 1,
                "topologyKey": "kubernetes.io/hostname",
                "whenUnsatisfiable": "DoNotSchedule",
                "matchLabelKeys": ["pod-template-hash"],
                "labelSelector": {"matchLabels": {"app": name}},
            }
        ]
    labels = {"app": name, OWNER: LABEL}
    add(
        "Deployment",
        name,
        {
            "replicas": replicas,
            "minReadySeconds": 0 if spot else 4,
            "strategy": {"type": "Recreate"}
            if spot
            else {"type": "RollingUpdate", "rollingUpdate": {"maxSurge": 1, "maxUnavailable": 0}},
            "selector": {"matchLabels": {"app": name}},
            "template": {"metadata": {"labels": labels}, "spec": pod},
        },
    )
    return container, pod


def http(path, port):
    return {"httpGet": {"path": path, "port": port}}


def data():
    add(
        "NetworkPolicy",
        "namespace-only",
        {
            "podSelector": {
                "matchExpressions": [{"key": "app", "operator": "NotIn", "values": ["preview-model-connect"]}]
            },
            "policyTypes": ["Ingress"],
            "ingress": [{"from": [{"podSelector": {}}]}],
        },
    )
    # All backend traffic stays inside this namespace, except cluster DNS and the dedicated tunnel connector.
    add(
        "NetworkPolicy",
        "private-egress",
        {
            "podSelector": {
                "matchExpressions": [
                    {
                        "key": "app",
                        "operator": "NotIn",
                        "values": ["preview-tunnel", "preview-tunnel-secondary"],
                    }
                ]
            },
            "policyTypes": ["Egress"],
            "egress": [
                {"to": [{"podSelector": {}}]},
                {
                    "to": [
                        {"namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": "kube-system"}}}
                    ],
                    "ports": [{"port": 53, "protocol": "UDP"}, {"port": 53, "protocol": "TCP"}],
                },
            ],
        },
    )
    init = r"""#!/bin/sh
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<'SQL'
\getenv business_password BUSINESS_PASSWORD
\getenv coach_password COACH_PASSWORD
CREATE ROLE business LOGIN PASSWORD :'business_password';
CREATE ROLE coach LOGIN PASSWORD :'coach_password';
CREATE DATABASE business OWNER business;
CREATE DATABASE coach;
REVOKE CONNECT ON DATABASE business FROM PUBLIC;
REVOKE CONNECT ON DATABASE coach FROM PUBLIC;
GRANT CONNECT ON DATABASE business TO business;
GRANT CONNECT ON DATABASE coach TO coach;
\connect coach
CREATE EXTENSION vector;
SQL
"""
    add("ConfigMap", "preview-db-init", data={"10-roles.sh": init})
    pvc("preview-pg-data", "4Gi")
    svc("preview-postgres", 5432)
    c, p = deploy(
        "preview-postgres",
        "pgvector/pgvector:pg17",
        resources("200m", "384Mi", "2", "1Gi"),
        secret="preview-postgres",
        envs=env(POSTGRES_USER="postgres", PGDATA="/var/lib/postgresql/data/pgdata"),
        args=["postgres", "-c", "shared_buffers=96MB", "-c", "max_connections=130"],
        probe={"exec": {"command": ["sh", "-ec", "pg_isready -h 127.0.0.1 -U postgres -d coach"]}},
    )
    mount(c, p, "preview-pg-data", "/var/lib/postgresql/data", "persistentVolumeClaim")
    mount(c, p, "preview-db-init", "/docker-entrypoint-initdb.d")
    svc("preview-valkey", 6379)
    c, p = deploy(
        "preview-valkey",
        "valkey/valkey:8.0",
        resources("50m", "64Mi", "500m", "256Mi"),
        secret="preview-valkey",
        run_as=10001,
        command=[
            "sh",
            "-ec",
            'umask 077; printf "requirepass %s\\n" "$REDIS_PASSWORD" >/tmp/preview.conf; exec valkey-server /tmp/preview.conf --save "" --appendonly no --maxmemory 128mb --maxmemory-policy noeviction',
        ],
        probe={
            "exec": {
                "command": [
                    "sh",
                    "-ec",
                    'REDISCLI_AUTH="$REDIS_PASSWORD" VALKEYCLI_AUTH="$REDIS_PASSWORD" valkey-cli ping | grep -q PONG',
                ]
            }
        },
    )
    mount(c, p, "tmp", "/tmp", "emptyDir")


def api():
    svc("preview-api", 8788)
    if options.replicas > 1:
        add(
            "PodDisruptionBudget",
            "preview-api",
            {"minAvailable": 1, "selector": {"matchLabels": {"app": "preview-api"}}},
        )
    c, p = deploy(
        "preview-api",
        options.api_image,
        resources("150m", "128Mi", "1", "512Mi"),
        replicas=options.replicas,
        spot=False,
        run_as=10001,
        secret="preview-api",
        probe=http("/healthz", 8788),
        envs=env(
            API_HOST="0.0.0.0",
            API_PORT="8788",
            PROBLEMS_DIR="/app/problems",
            REDIS_ADDR="preview-valkey:6379",
            SITE_ORIGINS=options.origin,
            STEP_GRPC_ADDR=f"preview-step-ai.{NS}.svc:8811",
            STEP_GRPC_CA_FILE="/roots/ca.crt",
            STEP_SESSION_OWNER="pages",
            STEP_LEGACY_FALLBACK=0,
            LEARNING_EVENTS=int(options.phase >= 3),
            SYNC_GITHUB_API="http://preview-git:8080",
            GITHUB_OAUTH_BASE="http://preview-git:8080",
        ),
    )
    if options.phase >= 2:
        c["env"] += env(GITHUB_APP_CLIENT_ID="step-preview-only", GITHUB_APP_SLUG="step-preview-only")
        c["env"].append(
            {
                "name": "GITHUB_APP_CLIENT_SECRET",
                "valueFrom": {
                    "secretKeyRef": {"name": "preview-oauth-fixture", "key": "GITHUB_APP_CLIENT_SECRET"}
                },
            }
        )
    wait_for_db(p)
    mount(c, p, "step-roots", "/roots")
    c["securityContext"]["readOnlyRootFilesystem"] = True
    c["livenessProbe"] = {**http("/healthz", 8788), "periodSeconds": 15, "failureThreshold": 4}
    c["env"] += env(GOMEMLIMIT="360MiB", GOMAXPROCS=2)
    c["lifecycle"] = {"preStop": {"exec": {"command": ["python", "-c", "import time;time.sleep(6)"]}}}
    c["readinessProbe"].update(periodSeconds=2)
    p["terminationGracePeriodSeconds"] = 32


def fixture():
    add("ConfigMap", "preview-fixture-code", data={"fixture.py": (HERE / "fixture.py").read_text()})
    svc("preview-git", 8080)
    pvc("preview-git-data", "1Gi")
    c, p = deploy(
        "preview-git",
        options.api_image,
        resources("25m", "48Mi", "500m", "160Mi"),
        command=["python", "-B", "/fixture/fixture.py"],
        probe=http("/healthz", 8080),
        run_as=10001,
        secret="preview-oauth-fixture",
        envs=env(PREVIEW_ORIGIN=options.origin),
    )
    c["env"].append(
        {"name": "PREVIEW_NAMESPACE", "valueFrom": {"fieldRef": {"fieldPath": "metadata.namespace"}}}
    )
    p["securityContext"]["fsGroup"] = 10001
    mount(c, p, "preview-git-data", "/data", "persistentVolumeClaim")
    mount(c, p, "preview-fixture-code", "/fixture")
    c["securityContext"]["readOnlyRootFilesystem"] = True


def edge(secondary=False):
    c, p = deploy(
        "preview-tunnel-secondary" if secondary else "preview-tunnel",
        "cloudflare/cloudflared:latest",
        resources("25m", "48Mi", "500m", "192Mi"),
        run_as=65532,
        probe=http("/ready", 2000),
        args=[
            "tunnel",
            "--no-autoupdate",
            "--metrics",
            "0.0.0.0:2000",
            "--protocol",
            "http2",
            "run",
            "--token-file",
            "/connector/token",
        ],
    )
    if secondary:
        if options.phase != 4 or not options.edge_node or options.data_node == options.edge_node:
            raise ValueError("A second connector requires separate edge and data nodes in stage 4")
        if not options.connector_origins:
            raise ValueError("Pass ClusterIPs for the current isolated API, Git fixture and Grafana services")
        services = ["preview-api", "preview-git", "preview-grafana"]
        ips = [ipaddress.ip_address(value) for value in options.connector_origins]
        if len(set(ips)) != 3 or any(not ip.is_private or ip.is_loopback or ip.is_link_local for ip in ips):
            raise ValueError("Expected three distinct private service addresses")
        # The cluster DNS points at the ingress node's network. The second
        # connector uses its own node's resolver for the external edge, and
        # resolves only these three internal origins from their stable Services.
        p["dnsPolicy"] = "Default"
        p["hostAliases"] = [
            {"ip": str(ip), "hostnames": [f"{svc}.{NS}.svc.cluster.local"]}
            for svc, ip in zip(services, ips, strict=True)
        ]
    else:
        p["nodeSelector"] = {"kubernetes.io/hostname": options.edge_node or options.data_node}
    mount(c, p, "preview-connector", "/connector", "secret")
    c["securityContext"]["readOnlyRootFilesystem"] = True


def model_connector():
    if not options.edge_node or not options.model_ip:
        raise ValueError("Specify the connected node and the resolved private model relay address")
    ip = ipaddress.ip_address(options.model_ip)
    if (
        not isinstance(ip, ipaddress.IPv4Address)
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_unspecified
        or ip.is_multicast
    ):
        raise ValueError("Expected the model relay IPv4 address")
    name = "preview-model-connect"
    add(
        "NetworkPolicy",
        name,
        {
            "podSelector": {"matchLabels": {"app": name}},
            "policyTypes": ["Ingress", "Egress"],
            "ingress": [
                {
                    "from": [
                        {
                            "podSelector": {
                                "matchLabels": {
                                    "app.kubernetes.io/name": "step-ai",
                                    "app.kubernetes.io/instance": "preview",
                                    "app.kubernetes.io/component": "server",
                                }
                            }
                        }
                    ],
                    "ports": [{"port": 8443, "protocol": "TCP"}],
                }
            ],
            "egress": [
                {"to": [{"ipBlock": {"cidr": f"{ip}/32"}}], "ports": [{"protocol": "TCP", "port": 443}]}
            ],
        },
    )
    add("ConfigMap", name, data={"connect.py": (HERE / "model/connect.py").read_text()})
    svc(name, 8443)
    c, p = deploy(
        name,
        options.api_image,
        resources("20m", "32Mi", "300m", "96Mi"),
        command=["python", "-B", "/bridge/connect.py"],
        run_as=10001,
        probe={"tcpSocket": {"port": 8443}},
    )
    p["nodeSelector"] = {"kubernetes.io/hostname": options.edge_node}
    p["hostAliases"] = [{"ip": str(ip), "hostnames": ["step-model-preview.codingdance.cn"]}]
    c["env"].append(
        {"name": "PREVIEW_NAMESPACE", "valueFrom": {"fieldRef": {"fieldPath": "metadata.namespace"}}}
    )
    c["securityContext"]["readOnlyRootFilesystem"] = True
    mount(c, p, name, "/bridge")


def wait_for_db(pod):
    # A new pod can start before its network policy has converged.
    pod["initContainers"] = [
        {
            "name": "database-ready",
            "image": options.api_image,
            "imagePullPolicy": "IfNotPresent",
            "command": [
                "python",
                "-c",
                "import socket,time\nfor _ in range(60):\n try:\n  socket.create_connection(('preview-postgres',5432),timeout=2).close();break\n except OSError:time.sleep(1)\nelse:raise TimeoutError('Database unavailable')",
            ],
            "resources": resources("10m", "24Mi", "200m", "64Mi"),
            "securityContext": {
                "runAsUser": 10001,
                "runAsNonRoot": True,
                "allowPrivilegeEscalation": False,
                "capabilities": {"drop": ["ALL"]},
            },
        }
    ]


def broker():
    pvc("preview-kafka-data", "4Gi")
    svc("preview-kafka", 9092)
    c, p = deploy(
        "preview-kafka",
        "apache/kafka:4.4.0",
        resources("250m", "512Mi", "2", "1536Mi"),
        envs=env(
            KAFKA_NODE_ID="1",
            KAFKA_PROCESS_ROLES="broker,controller",
            KAFKA_LISTENERS="INTERNAL://:9092,CONTROLLER://:9093",
            KAFKA_ADVERTISED_LISTENERS="INTERNAL://preview-kafka:9092",
            KAFKA_LISTENER_SECURITY_PROTOCOL_MAP="INTERNAL:PLAINTEXT,CONTROLLER:PLAINTEXT",
            KAFKA_INTER_BROKER_LISTENER_NAME="INTERNAL",
            KAFKA_CONTROLLER_LISTENER_NAMES="CONTROLLER",
            KAFKA_CONTROLLER_QUORUM_VOTERS="1@127.0.0.1:9093",
            KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR=1,
            KAFKA_OFFSETS_TOPIC_NUM_PARTITIONS=3,
            KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR=1,
            KAFKA_TRANSACTION_STATE_LOG_MIN_ISR=1,
            KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS=100,
            KAFKA_AUTO_CREATE_TOPICS_ENABLE="false",
            KAFKA_LOG_RETENTION_HOURS=48,
            KAFKA_LOG_RETENTION_BYTES=268435456,
            KAFKA_LOG_SEGMENT_BYTES=33554432,
            KAFKA_LOG_DIRS="/var/lib/kafka/data/kraft",
            KAFKA_HEAP_OPTS="-Xms128m -Xmx512m",
            CLUSTER_ID="Z6A0fg-wQJOB2Rpqi9PYRA",
        ),
        probe={"tcpSocket": {"port": 9092}},
    )
    p["securityContext"]["fsGroup"] = 1000
    p["enableServiceLinks"] = False
    mount(c, p, "preview-kafka-data", "/var/lib/kafka/data", "persistentVolumeClaim")


def events():
    c, p = deploy(
        "preview-events",
        options.api_image,
        resources("50m", "64Mi", "500m", "256Mi"),
        command=["/app/cd-events"],
        envs=env(
            KAFKA_BROKERS="preview-kafka:9092",
            KAFKA_TOPIC="codingdance.learning.v1",
            KAFKA_GROUP="preview-learning-daily-v1",
            GOMAXPROCS=2,
            GOMEMLIMIT="180MiB",
        ),
        secret="preview-events",
        run_as=10001,
    )
    c["securityContext"]["readOnlyRootFilesystem"] = True
    wait_for_db(p)


def main():
    global options
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--phase", type=int, choices=(1, 2, 3, 4), required=True)
    parser.add_argument(
        "--section",
        choices=(
            "data",
            "api",
            "edge",
            "secondary",
            "model-connector",
            "fixture",
            "broker",
            "events",
            "monitor",
            "all",
        ),
        default="all",
    )
    parser.add_argument("--data-node", required=True)
    parser.add_argument("--edge-node")
    parser.add_argument("--model-ip")
    parser.add_argument("--connector-origins", nargs=3, metavar=("API_IP", "FIXTURE_IP", "GRAFANA_IP"))
    parser.add_argument("--api-image", required=True)
    parser.add_argument("--origin", required=True)
    parser.add_argument("--replicas", type=int, choices=(1, 2), default=1)
    options = parser.parse_args()
    if options.section in ("all", "data"):
        data()
    if options.section in ("all", "api"):
        api()
    if options.section in ("all", "edge"):
        edge()
    if options.section == "model-connector" or (options.section == "all" and options.model_ip):
        model_connector()
    if options.section == "secondary" or (options.section == "all" and options.connector_origins):
        edge(secondary=True)
    if options.phase >= 2 and options.section in ("all", "fixture"):
        fixture()
    if options.phase >= 3 and options.section in ("broker", "all"):
        broker()
    if options.phase >= 3 and options.section in ("events", "all"):
        events()
    if options.phase >= 4 and options.section in ("all", "monitor"):
        from monitor import build

        build(add, svc, deploy, mount, resources, env, pvc, http, dual_edge=bool(options.connector_origins))
    print(json.dumps({"apiVersion": "v1", "kind": "List", "items": items}, indent=2))


if __name__ == "__main__":
    main()
