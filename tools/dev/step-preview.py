"""Run the built site with ephemeral PostgreSQL, Redis, Go and Python on loopback."""

import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path
import secrets
import shutil
import signal
import socket
import tempfile
import time
import urllib.request

from local_stack import ROOT, Processes, port, run

WEB = "http://127.0.0.1:8788"


def smoke():
    # No credentials or cloud model environment are supplied. Exercise the selected route via Pages.
    req = urllib.request.Request(
        WEB + "/api/companion/hint-reveal",
        data=json.dumps(
            {
                "consent_mode": "on_demand",
                "user_consented": True,
                "locale": "zh",
                "problem_id": "1",
                "intent": "hint",
                "hint_level": "L2",
            }
        ).encode(),
        headers={"Origin": WEB, "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=10) as reply:
        result = json.load(reply)
    if (
        result.get("source") != "step_rules"
        or not result.get("references")
        or not result.get("server_catalog")
    ):
        raise RuntimeError("Expected a rule-based Step answer with a local lesson reference")
    print("Pages → Go → gRPC → Python → PostgreSQL ✓", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check the live route, then tear down the stack")
    parser.add_argument(
        "--browser", action="store_true", help="Also run the local browser regression, then exit"
    )
    opts = parser.parse_args()
    for name in ("node", "go", "uv", "postgres", "initdb", "redis-server"):
        if not shutil.which(name):
            raise SystemExit(f"Missing {name}. See services/coach/README.md for local prerequisites.")
    for number in (8788, 8790):
        with socket.socket() as test:
            test.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                test.bind(("127.0.0.1", number))
            except OSError:
                raise SystemExit(
                    f"Port {number} is already in use. The existing listener was left untouched."
                ) from None
    if not (ROOT / "site/out/index.html").is_file():
        raise SystemExit("Build the site first with (cd site && npm run build).")
    base = {k: os.environ[k] for k in ("HOME", "PATH", "TMPDIR", "LANG") if k in os.environ}
    base.update(WRANGLER_SEND_METRICS="false", CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV="false")
    with tempfile.TemporaryDirectory(prefix="cd-step-") as tmp, ExitStack() as stack:
        root = Path(tmp)
        children = Processes(root, stack, base)
        pg, red, api, http, rpc = [port() for _ in range(5)]
        service_dir = ROOT / "services/coach"
        print("Preparing a temporary local Step environment…", flush=True)
        run(
            "uv",
            "sync",
            "--project",
            service_dir,
            "--python",
            "3.12",
            "--frozen",
            "--no-dev",
            env=dict(base, UV_PROJECT_ENVIRONMENT=str(root / "venv")),
        )
        run("go", "build", "-o", root / "cd-api", "./cmd/cd-api", env=base)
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
        children.ready(
            children.launch(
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
            ),
            pg,
        )
        children.ready(
            children.launch(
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
                "--port",
                red,
            ),
            red,
        )
        dsn = f"postgres://step@127.0.0.1:{pg}/postgres?sslmode=disable"
        token = secrets.token_hex(24)
        coach = dict(
            base,
            PYTHONPATH=str(service_dir),
            STEP_DATABASE_URL=dsn,
            STEP_SERVICE_TOKEN=token,
            STEP_GRPC_PORT=str(rpc),
            STEP_HTTP_PORT=str(http),
        )
        python = root / "venv/bin/python"
        print(run(python, "-m", "step_ai", "bootstrap", env=coach), flush=True)
        children.ready(children.launch("step", python, "-m", "step_ai", "serve", env=coach), http)
        gateway = dict(
            base,
            DATABASE_URL=dsn,
            SESSION_SECRET=secrets.token_hex(32),
            STEP_SERVICE_TOKEN=token,
            REDIS_ADDR=f"127.0.0.1:{red}",
            API_HOST="127.0.0.1",
            API_PORT=str(api),
            SITE_ORIGINS=WEB,
            STEP_GRPC_ADDR=f"127.0.0.1:{rpc}",
            STEP_SESSION_OWNER="pages",
        )
        children.ready(children.launch("api", root / "cd-api", env=gateway), api)
        web = dict(base, CD_LOCAL_API=f"http://127.0.0.1:{api}", CD_API_GROUPS="companion")
        children.ready(children.launch("pages", "node", "tools/dev/preview.mjs", env=web), 8788)
        smoke()
        if opts.browser:
            browser_env = dict(base, STEP_EXPECT_RPC="1")
            for key in ("CHROME_PATH", "PRACTICE_SCREENSHOT_DIR"):
                if key in os.environ:
                    browser_env[key] = os.environ[key]
            print(run("node", "tools/practice-ui/coach.test.mjs", env=browser_env), flush=True)
        elif not opts.check:
            print(f"小步本机预览  {WEB}/p/1/   Ctrl+C 退出并清理临时数据", flush=True)
            while True:
                children.check()
                time.sleep(1)


def interrupt(*_):
    raise KeyboardInterrupt


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, interrupt)
    try:
        main()
    except KeyboardInterrupt:
        print("本机预览已停止。")
