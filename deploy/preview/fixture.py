"""Synthetic repository and identity provider for the private Preview only.

Only a single demonstration profile exists. This service does not call GitHub.
It exposes the minimum test contract needed to check import and async write-back.
"""

import base64
import hashlib
import json
import os
import secrets
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

LOGIN = "step-demo"
REPO = "/repos/" + LOGIN + "/hot100-progress"
PROFILE = {
    "id": 70101,
    "login": LOGIN,
    "avatar_url": "/brand/hot100-icon.svg",
    "created_at": "2020-01-01T00:00:00Z",
}
DATA = Path("/data/repository.json")
CLIENT = "step-preview-only"
pending = {}
trees = {}
commits = {}


def sha(content):
    data = content.encode()
    return hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest()


def read():
    if DATA.exists():
        return json.loads(DATA.read_text())
    return {
        "head": "1" * 40,
        "files": {
            "progress.json": json.dumps(
                {"version": 1, "problems": {"62": {"status": "曾通过", "updatedAt": "2026-12-01"}}},
                ensure_ascii=False,
            ),
            "settings.json": json.dumps({"version": 1, "langs": ["python", "go"]}),
            "solutions/python/0001.两数之和.py": "class Solution:\n    def twoSum(self, nums, target):\n        return [0, 1]\n",
        },
    }


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def send(self, status, data=None, location=None):
        raw = json.dumps(data, ensure_ascii=False).encode() if data is not None else b""
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        if location:
            self.send_header("Location", location)
        self.end_headers()
        if raw:
            self.wfile.write(raw)

    def authorized(self):
        return secrets.compare_digest(
            self.headers.get("Authorization", ""), "Bearer " + os.environ["DEMO_TOKEN"]
        )

    def do_GET(self):
        url = urlsplit(self.path)
        p = url.path
        if p == "/healthz":
            return self.send(200, {"service": "preview-git", "fixture": True})
        if p == "/login/oauth/authorize":
            q = parse_qs(url.query)
            redirect = os.environ["PREVIEW_ORIGIN"] + "/api/auth/callback"
            state = q.get("state", [""])[0]
            if (
                q.get("client_id") != [CLIENT]
                or q.get("redirect_uri") != [redirect]
                or not state
                or len(state) > 128
            ):
                return self.send(400)
            now = time.monotonic()
            for item in list(pending):
                if pending[item] < now:
                    del pending[item]
            if len(pending) >= 64:
                return self.send(429)
            code = secrets.token_urlsafe(24)
            pending[code] = now + 90
            return self.send(302, location=redirect + "?" + urlencode({"code": code, "state": state}))
        if not self.authorized():
            return self.send(401)
        if p == "/user":
            return self.send(200, PROFILE)
        if p == "/user/installations":
            return self.send(
                200,
                {
                    "installations": [
                        {
                            "id": 11,
                            "account": {"login": LOGIN},
                            "repository_selection": "all",
                            "permissions": {},
                            "created_at": "2020-01-01T00:00:00Z",
                        }
                    ]
                },
            )
        if p.startswith("/user/starred/"):
            return self.send(204)
        repo = read()
        if p == REPO:
            return self.send(200, {"default_branch": "main", "created_at": "2020-01-01T00:00:00Z"})
        if p == REPO + "/git/ref/heads/main":
            return self.send(200, {"object": {"sha": repo["head"]}})
        if p == REPO + "/git/commits/" + repo["head"]:
            return self.send(200, {"tree": {"sha": repo["head"]}})
        if p in (REPO + "/git/trees/HEAD", REPO + "/git/trees/" + repo["head"]):
            files = [{"path": name, "type": "blob", "sha": sha(text)} for name, text in repo["files"].items()]
            return self.send(200, {"tree": files, "truncated": False, "sha": repo["head"]})
        if p.startswith(REPO + "/git/blobs/"):
            for text in repo["files"].values():
                if p.endswith("/" + sha(text)):
                    return self.send(
                        200, {"encoding": "base64", "content": base64.b64encode(text.encode()).decode()}
                    )
        return self.send(404)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        if not 0 < length <= 2**22:
            return self.send(413)
        try:
            body = json.loads(self.rfile.read(length))
        except ValueError:
            return self.send(400)
        p = urlsplit(self.path).path
        if p == "/login/oauth/access_token":
            if body.get("client_id") != CLIENT or not secrets.compare_digest(
                body.get("client_secret", ""), os.environ["GITHUB_APP_CLIENT_SECRET"]
            ):
                return self.send(403)
            if (
                body.get("redirect_uri") != os.environ["PREVIEW_ORIGIN"] + "/api/auth/callback"
                or pending.pop(body.get("code", ""), 0) < time.monotonic()
            ):
                return self.send(400)
            return self.send(200, {"access_token": os.environ["DEMO_TOKEN"]})
        if not self.authorized():
            return self.send(401)
        repo = read()
        if p == REPO + "/git/trees":
            if body.get("base_tree") != repo["head"]:
                return self.send(409)
            files = repo["files"].copy()
            for entry in body["tree"]:
                name = entry["path"]
                if not (
                    name in ("progress.json", "settings.json")
                    or name.startswith(("solutions/", "drafts/", "attempts/"))
                ):
                    return self.send(422)
                if entry.get("sha", True) is None:
                    files.pop(name, None)
                elif isinstance(entry.get("content"), str):
                    files[name] = entry["content"]
                else:
                    return self.send(422)
            key = secrets.token_hex(20)
            trees[key] = files
            return self.send(201, {"sha": key})
        if p == REPO + "/git/commits":
            if body.get("parents") != [repo["head"]] or body.get("tree") not in trees:
                return self.send(409)
            key = secrets.token_hex(20)
            commits[key] = (repo["head"], trees.pop(body["tree"]))
            return self.send(201, {"sha": key})
        if p == REPO + "/git/refs/heads/main" and self.command == "PATCH":
            candidate = commits.pop(body.get("sha", ""), None)
            if not candidate or candidate[0] != repo["head"]:
                return self.send(409)
            temp = DATA.with_suffix(".tmp")
            temp.write_text(json.dumps({"head": body["sha"], "files": candidate[1]}, ensure_ascii=False))
            temp.replace(DATA)
            return self.send(200, {"object": {"sha": body["sha"]}})
        return self.send(404)

    do_PATCH = do_POST


if __name__ == "__main__":
    if os.environ.get("PREVIEW_NAMESPACE") != "coding-dance-preview":
        raise RuntimeError("Only supported inside the isolated preview")
    HTTPServer(("0.0.0.0", 8080), Fixture).serve_forever()
