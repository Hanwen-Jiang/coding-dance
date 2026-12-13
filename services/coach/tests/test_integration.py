"""Real Go HTTP handler -> TLS gRPC -> Python -> loopback HTTP model or local rules."""

import asyncio
import json
import os
import secrets
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from step_ai.app import create_app
from step_ai.catalog import Catalog
from step_ai.config import Settings
from step_ai.storage import Store

ROOT = Path(__file__).resolve().parents[3]
pytestmark = pytest.mark.skipif(
    os.getenv("TEST_STEP_GO") != "1" or not os.getenv("TEST_STEP_DATABASE_URL"),
    reason="Set TEST_STEP_GO=1 and TEST_STEP_DATABASE_URL to run TLS Go integration",
)


class LocalChat(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        assert self.path == "/v1/chat/completions"
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        supplied = json.loads(payload["messages"][-1]["content"])
        question = supplied["question"]
        self.server.requests.append((self.headers.get("X-Request-ID"), supplied))
        if question == "busy":
            self.send_error(429)
            return
        if question == "late":
            # The client must enforce the deadline while waiting for the first byte.
            self.server.release.wait(4)
            return
        answers = {
            "valid": "Do both indices refer to the same position?",
            "unsupported": "All tests passed.",
            "language": "这里的两次查找返回了相同的位置。",
        }
        content = json.dumps({"title": "Step", "hint": answers[question]}) if question in answers else "{"
        raw = json.dumps(
            {"choices": [{"message": {"content": content}}], "usage": {"total_tokens": 173}}
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


@pytest.mark.asyncio
async def test_go_over_tls(tmp_path):
    dsn = os.environ["TEST_STEP_DATABASE_URL"]
    store = Store(dsn, Catalog(ROOT))
    await store.start()
    try:
        await store.bootstrap()
    finally:
        await store.close()

    cert = tmp_path / "server.crt"
    key = tmp_path / "server.key"
    await asyncio.to_thread(
        subprocess.run,
        [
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
            str(key),
            "-out",
            str(cert),
        ],
        capture_output=True,
        check=True,
        timeout=15,
    )
    secret = secrets.token_hex(24)
    base_env = {
        k: os.environ[k] for k in ("PATH", "HOME", "TMPDIR", "GOCACHE", "GOPATH", "LANG") if k in os.environ
    }

    async def gateway(app, *, provider=False):
        addr = f"127.0.0.1:{app.state.grpc_port}"
        target = "TEST_STEP_PROVIDER_ADDR" if provider else "TEST_STEP_GRPC_ADDR"
        test = "TestStepProviderIntegration" if provider else "TestStepPythonIntegration"
        env = dict(base_env, GIN_MODE="release", TEST_STEP_CA_FILE=str(cert), TEST_STEP_TOKEN=secret)
        env[target] = addr
        proc = await asyncio.create_subprocess_exec(
            "go",
            "test",
            "-count=1",
            "-v",
            "-run",
            f"^{test}$",
            "./internal/api",
            cwd=ROOT,
            env=env,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        try:
            out, _ = await asyncio.wait_for(proc.communicate(), timeout=150)
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
        text = out.decode()
        assert proc.returncode == 0 and f"--- PASS: {test}" in text, text
        print(text, file=sys.stdout)

    common = {"dsn": dsn, "grpc_port": 0, "token": secret, "tls_cert": str(cert), "tls_key": str(key)}
    app = create_app(Settings(**common))
    async with app.router.lifespan_context(app):
        await gateway(app)
    with ThreadingHTTPServer(("127.0.0.1", 0), LocalChat) as model:
        model.requests = []
        model.release = threading.Event()
        thread = threading.Thread(target=model.serve_forever, daemon=True)
        thread.start()
        try:
            cfg = Settings(
                **common,
                model_base=f"http://127.0.0.1:{model.server_port}/v1",
                model="loopback-fixture",
                model_timeout=0.45,
            )
            app = create_app(cfg)
            async with app.router.lifespan_context(app):
                await gateway(app, provider=True)
                assert len(model.requests) == 6
                for request_id, item in model.requests:
                    assert request_id and not item["full_pass"]
                    assert item["related"] and len(item["material"]["clues"]) == 1
                    assert "subject" not in item and "reference_notes" not in item["material"]
                    assert "should not pass" not in str(item)
                    assert not ({"run_id", "case_id", "revision"} & item["run"].keys())
                async with app.state.tutor.store.pool.connection() as conn:
                    counters = await (
                        await conn.execute(
                            "SELECT count(*) n,sum(tokens) tokens FROM step_ai.generation WHERE request_id=ANY(%s)",
                            ([row[0] for row in model.requests],),
                        )
                    ).fetchone()
                    assert counters == {"n": 6, "tokens": 4 * 173}
        finally:
            model.release.set()
            await asyncio.to_thread(model.shutdown)
            thread.join(timeout=3)
