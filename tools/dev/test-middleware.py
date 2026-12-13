"""Exercise isolated PostgreSQL, Redis and Kafka processes with the real Go binaries.

Run on macOS/Linux with KAFKA_HOME pointing at an extracted Apache Kafka distribution.
Every listener is on loopback. Databases, topics and logs are temporary.
TEST_MIDDLEWARE_TLS=1 additionally verifies Redis and Kafka client TLS with a temporary CA.
"""

from __future__ import annotations

from contextlib import ExitStack
import json
import os
from pathlib import Path
import secrets
import shutil
import tempfile
import urllib.error
import urllib.request

from local_stack import ROOT, Processes, eventually, port, run, stop


def request(address: str):
    fixture = {
        "consent_mode": "on_demand",
        "user_consented": True,
        "intent": "hint",
        "hint_level": "L1",
        "problem_id": "62",
        "locale": "en",
    }
    req = urllib.request.Request(
        "http://" + address + "/api/companion/hint-reveal",
        headers={"Origin": "http://127.0.0.1:8788", "Content-Type": "application/json"},
        data=json.dumps(fixture).encode(),
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, json.load(error)


def main():
    if "KAFKA_HOME" not in os.environ:
        raise SystemExit("Set KAFKA_HOME to an extracted Kafka 4.x distribution.")
    kafka = Path(os.environ["KAFKA_HOME"]).resolve()
    for exe in ("go", "java", "postgres", "initdb", "psql", "redis-server"):
        if not shutil.which(exe):
            raise SystemExit(f"{exe} is required")
    with tempfile.TemporaryDirectory(prefix="cd-it-") as tmp, ExitStack() as stack:
        root = Path(tmp)
        base = {k: os.environ[k] for k in ("HOME", "PATH", "JAVA_HOME", "TMPDIR") if k in os.environ}
        base.update(LANG="en_US.UTF-8", KAFKA_HEAP_OPTS="-Xms128m -Xmx320m", LOG_DIR=str(root / "logs"))

        processes = Processes(root, stack, base)
        launch, ready = processes.launch, processes.ready

        secure = os.environ.get("TEST_MIDDLEWARE_TLS") == "1"
        pg, red, broker, controller = [port() for _ in range(4)]
        redis_flags = ["--port", red]
        client_flags = []
        broker_security = ""
        listener = "PLAINTEXT"
        if secure:
            # A fresh self-signed fixture with an explicit loopback SAN. No host CA is modified.
            cert, key = root / "loopback.pem", root / "key.pem"
            run(
                "openssl",
                "req",
                "-x509",
                "-newkey",
                "rsa:2048",
                "-nodes",
                "-days",
                "1",
                "-subj",
                "/CN=localhost",
                "-addext",
                "subjectAltName=IP:127.0.0.1",
                "-keyout",
                key,
                "-out",
                cert,
                env=base,
            )
            for name in ("TEST_REDIS", "TEST_KAFKA", "REDIS", "KAFKA", "STEP_KAFKA"):
                base[name + "_TLS"] = "1"
                base[name + "_CA_FILE"] = str(cert)
            redis_flags = [
                "--port",
                0,
                "--tls-port",
                red,
                "--tls-cert-file",
                cert,
                "--tls-key-file",
                key,
                "--tls-ca-cert-file",
                cert,
                "--tls-auth-clients",
                "no",
            ]
            password = secrets.token_hex(16)
            key_store, trust_store = root / "server.p12", root / "trust.p12"
            run(
                "openssl",
                "pkcs12",
                "-export",
                "-inkey",
                key,
                "-in",
                cert,
                "-out",
                key_store,
                "-name",
                "broker",
                "-passout",
                "pass:" + password,
                env=base,
            )
            run(
                "keytool",
                "-importcert",
                "-noprompt",
                "-alias",
                "broker",
                "-keystore",
                trust_store,
                "-storetype",
                "PKCS12",
                "-storepass",
                password,
                "-file",
                cert,
                env=base,
            )
            trust = f"ssl.truststore.type=PKCS12\nssl.truststore.location={trust_store}\nssl.truststore.password={password}\n"
            broker_security = (
                trust
                + f"ssl.keystore.type=PKCS12\nssl.keystore.location={key_store}\nssl.keystore.password={password}\nssl.key.password={password}\n"
            )
            client = root / "admin.properties"
            client.write_text("security.protocol=SSL\n" + trust)
            client_flags = ["--command-config", client]
            listener = "SSL"
            print("TLS enabled for Redis, Go Kafka clients and the Python evaluation sampler.", flush=True)
        run(
            "initdb",
            "--no-locale",
            "--encoding=UTF8",
            "--auth=trust",
            "-U",
            "step",
            "-D",
            root / "pg",
            env=base,
        )
        ready(
            launch(
                "postgres",
                "postgres",
                "-D",
                root / "pg",
                "-k",
                root,
                "-p",
                pg,
                "-h",
                "127.0.0.1",
                "-c",
                "shared_buffers=16MB",
                "-c",
                "max_connections=40",
            ),
            pg,
        )
        ready(
            launch(
                "redis",
                "redis-server",
                "--dir",
                root,
                "--save",
                "",
                "--appendonly",
                "no",
                "--bind",
                "127.0.0.1",
                *redis_flags,
            ),
            red,
        )
        pg_url = f"postgres://step@127.0.0.1:{pg}/postgres?sslmode=disable"
        redis_addr, brokers = f"127.0.0.1:{red}", f"127.0.0.1:{broker}"
        config = root / "broker.properties"
        config.write_text(f"""process.roles=broker,controller
node.id=1
controller.quorum.bootstrap.servers=127.0.0.1:{controller}
listeners={listener}://{brokers},CONTROLLER://127.0.0.1:{controller}
advertised.listeners={listener}://{brokers},CONTROLLER://127.0.0.1:{controller}
inter.broker.listener.name={listener}
controller.listener.names=CONTROLLER
listener.security.protocol.map={listener}:{listener},CONTROLLER:PLAINTEXT
{broker_security}
log.dirs={root / "broker-data"}
offsets.topic.replication.factor=1
offsets.topic.num.partitions=3
transaction.state.log.replication.factor=1
transaction.state.log.min.isr=1
auto.create.topics.enable=false
group.initial.rebalance.delay.ms=50
log.segment.bytes=16777216
""")
        storage = kafka / "bin/kafka-storage.sh"
        cluster = run(storage, "random-uuid", env=base).splitlines()[-1]
        run(storage, "format", "--standalone", "-t", cluster, "-c", config, env=base)

        def start_broker():
            return ready(launch("kafka", kafka / "bin/kafka-server-start.sh", config), broker)

        broker_proc = start_broker()
        for topic in ("codingdance.test.v1", "codingdance.learning.v1"):
            run(
                kafka / "bin/kafka-topics.sh",
                "--bootstrap-server",
                brokers,
                "--create",
                "--topic",
                topic,
                "--partitions",
                "3",
                "--replication-factor",
                "1",
                *client_flags,
                env=base,
            )
        tests = dict(
            base,
            TEST_DATABASE_URL=pg_url,
            TEST_REDIS_ADDR=redis_addr,
            TEST_KAFKA_BROKERS=brokers,
            TEST_KAFKA_TOPIC="codingdance.test.v1",
        )
        print(
            run(
                "go",
                "test",
                "-race",
                "-count=1",
                "./internal/api",
                "./internal/learning",
                "./internal/stream",
                env=tests,
            ),
            flush=True,
        )
        # Optional cross-language pass. Reuse the Go test topic containing a real practice.run,
        # a duplicate delivery, one coach event and a malformed value.
        ai_python = os.environ.get("TEST_STEP_PYTHON")
        if ai_python:
            ai_root = ROOT / "services/coach"
            http_port, grpc_port = port(), port()
            token = secrets.token_hex(24)
            ai_env = dict(
                base,
                PYTHONPATH=str(ai_root),
                STEP_REPO_ROOT=str(ROOT),
                STEP_DATABASE_URL=pg_url,
                STEP_SERVICE_TOKEN=token,
                STEP_HTTP_PORT=str(http_port),
                STEP_GRPC_PORT=str(grpc_port),
                STEP_KAFKA_BROKERS=brokers,
                KAFKA_TOPIC=tests["TEST_KAFKA_TOPIC"],
            )
            print(run(ai_python, "-m", "step_ai", "bootstrap", env=ai_env), flush=True)
            server = ready(launch("step-ai", ai_python, "-m", "step_ai", "serve", env=ai_env), http_port)
            sampler, sampler_log = launch("step-sampler", ai_python, "-m", "step_ai", "consume", env=ai_env)
            rpc_env = dict(base, TEST_STEP_GRPC_ADDR=f"127.0.0.1:{grpc_port}", TEST_STEP_TOKEN=token)
            print(
                run(
                    "go",
                    "test",
                    "-count=1",
                    "-run",
                    "^TestStepPythonIntegration$",
                    "./internal/api",
                    env=rpc_env,
                ),
                flush=True,
            )

            def ai_sql(statement):
                if sampler.poll() is not None:
                    raise RuntimeError(sampler_log.read_text()[-800:])
                return run("psql", pg_url, "-Atc", statement, env=base)

            eventually(
                lambda: (
                    ai_sql("SELECT count(*) FROM step_ai.rejected") == "1"
                    and ai_sql("SELECT count(*) FROM step_ai.receipt") == "1"
                ),
                "Kafka sampling did not complete",
                timeout=35,
            )
            assert ai_sql("SELECT sum(events) FROM step_ai.activity") == "1"
            endpoint = f"http://127.0.0.1:{http_port}/v1/evaluations/from-activity"
            req = urllib.request.Request(
                endpoint, method="POST", headers={"Authorization": "Bearer " + token}
            )
            with urllib.request.urlopen(req, timeout=10) as response:
                result = json.load(response)
            assert result["total"] == result["passed"] == 8 and result["sample"][0]["failures"] == 1, result
            print(
                "Go -> gRPC -> Python -> pgvector passed. Kafka replay -> 1 unique failed attempt, "
                "1 rejected coordinate, 8/8 activity-selected evaluations passed.",
                flush=True,
            )
            stop(sampler)
            stop(server)
        for binary in ("cd-api", "cd-events"):
            run("go", "build", "-o", root / binary, "./cmd/" + binary, env=base)
        # The process test has a separate schema. No test fixtures enter the normal Git sync worker.
        run("psql", pg_url, "-v", "ON_ERROR_STOP=1", "-c", "CREATE SCHEMA workers", env=base)
        url = pg_url + "&search_path=workers"
        cfg = dict(
            base,
            DATABASE_URL=url,
            REDIS_ADDR=redis_addr,
            LEARNING_EVENTS="1",
            API_HOST="127.0.0.1",
            SITE_ORIGINS="http://127.0.0.1:8788",
            SESSION_SECRET=secrets.token_hex(32),
        )

        def sql(statement):
            return run("psql", pg_url, "-Atc", statement, env=dict(base, PGOPTIONS="-c search_path=workers"))

        ports = [port(), port()]
        for number in ports:
            ready(launch(f"api-{number}", root / "cd-api", env=dict(cfg, API_PORT=str(number))), number)
        stop(broker_proc)
        consumers = dict(base, DATABASE_URL=url, KAFKA_BROKERS=brokers)
        worker, log = launch("events", root / "cd-events", env=consumers)
        addresses = [f"127.0.0.1:{p}" for p in ports]
        for i in range(31):
            status, reply = request(addresses[i % 2])
            assert status == (200 if i < 30 else 429), (i, status, reply)
        assert sql("SELECT count(*) FROM learning_outbox WHERE sent_at IS NULL") == "30"
        initial = json.loads(run(root / "cd-events", "-report", "-days", 1, env=cfg))
        assert initial["pending"] == 30 and not initial["daily"], initial
        print(
            "During Kafka outage: two Go processes accepted 30 requests, shared limit rejected #31, 30 outbox rows.",
            flush=True,
        )
        eventually(
            lambda: "delivery deferred" in log.read_text() or worker.poll() is not None,
            "Expected a failed delivery while broker was down.",
            timeout=20,
        )
        assert worker.poll() is None, log.read_text()[-800:]
        start_broker()
        eventually(
            lambda: sql("SELECT count(*) FROM learning_receipts") == "30",
            "Consumer did not recover after Kafka restart.",
            timeout=65,
        )
        assert sql("SELECT sum(events) FROM learning_daily") == "30"
        assert sql("SELECT count(*) FROM learning_outbox WHERE sent_at IS NOT NULL") == "30"
        final = json.loads(run(root / "cd-events", "-report", "-days", 2, env=cfg))
        assert final["pending"] == 0 and final["retrying"] == 0 and final["rejected_records"] == 0, final
        assert sum(row["events"] for row in final["daily"]) == 30, final
        print("After Kafka restart: 30 receipts, 30 published, daily total 30, report backlog 0.", flush=True)


if __name__ == "__main__":
    main()
