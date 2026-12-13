"""Run in the dedicated Preview API pod against the synthetic provider only."""

import argparse
import http.client
import json
import os
from http.cookies import SimpleCookie
from urllib.parse import urlsplit
from uuid import uuid4

ORIGIN = os.environ.get("SITE_ORIGINS", "")
FIXTURE = "http://preview-git:8080"


class Demo:
    def __init__(self):
        if (
            os.environ.get("SYNC_GITHUB_API") != FIXTURE
            or os.environ.get("GITHUB_OAUTH_BASE") != FIXTURE
            or os.environ.get("GITHUB_APP_CLIENT_ID") != "step-preview-only"
            or not ORIGIN.endswith(".codingdance-step-preview.pages.dev")
        ):
            raise RuntimeError("Only a dedicated synthetic preview may be tested")
        self.cookies = {}

    def send(self, path, payload=None, method=None, status=200, *, fixture=False):
        if fixture:
            assert path.startswith("/login/oauth/authorize?")
        else:
            assert path.startswith("/api/")
        conn = http.client.HTTPConnection(
            "preview-git" if fixture else "127.0.0.1", 8080 if fixture else 8788, timeout=15
        )
        try:
            headers = {
                "Origin": ORIGIN,
                "X-Forwarded-Host": urlsplit(ORIGIN).hostname,
                "X-Forwarded-Proto": "https",
                "Content-Type": "application/json",
            }
            if not fixture:
                headers["Cookie"] = "; ".join(k + "=" + v for k, v in self.cookies.items())
            conn.request(
                method or ("GET" if payload is None else "POST"),
                path,
                None if payload is None else json.dumps(payload).encode(),
                headers,
            )
            res = conn.getresponse()
            raw = res.read()
            if res.status != status:
                raise RuntimeError(f"Unexpected {res.status} for {path.split('?')[0]}, expected {status}")
            if not fixture:
                for key, value in res.getheaders():
                    if key.lower() == "set-cookie":
                        for name, morsel in SimpleCookie(value).items():
                            if morsel.value:
                                self.cookies[name] = morsel.value
                            else:
                                self.cookies.pop(name, None)
            if status == 302:
                return res.getheader("Location")
            return json.loads(raw) if raw else {}
        finally:
            conn.close()

    def login(self):
        target = self.send("/api/auth/login?return=%2Fp%2F1%2F", status=302)
        assert target.startswith(FIXTURE + "/login/oauth/authorize?")
        callback = self.send(target[len(FIXTURE) :], status=302, fixture=True)
        assert callback.startswith(ORIGIN + "/api/auth/callback?")
        assert self.send(callback[len(ORIGIN) :], status=302) == "/p/1/"
        state = self.send("/api/session")
        assert state["user"]["login"] == "step-demo" and state["repo"]["accessible"]
        print("Synthetic login and session OK", flush=True)

    def verify_memory(self):
        url = "/api/companion/memory"
        assert not self.send(url)["enabled"], "Refusing to overwrite an existing demo preference"
        self.send(url, {"user_consented": False, "consent_mode": "on_demand"}, "PUT", 403)
        assert self.send(url, {"user_consented": True, "consent_mode": "on_demand"}, "PUT")["enabled"]
        try:
            request = {
                "problem_id": "1",
                "user_consented": True,
                "consent_mode": "on_demand",
                "code": "return [0,0]",
                "locale": "zh",
                "language": "javascript",
                "hint_level": "L2",
                "intent": "debug",
                "failed_case": {"actual": "[0,0]", "input": "[3,2,4]", "expected": "[1,2]"},
                "run": {
                    "run_id": "synthetic-run",
                    "revision": "r1",
                    "case_id": "case-2",
                    "scope": "sample",
                    "total": 1,
                    "verdict": "failed",
                },
            }
            answers = [self.send("/api/companion/chat", request) for _ in range(2)]
            assert all(a["source"] == "step_rules" and "固定" in a["hint"] for a in answers)
            assert not answers[0]["memory_used"] and answers[1]["memory_used"]
            records = self.send(url)["records"]
            assert len(records) == 1 and records[0]["requests"] == 2
            assert not ({"subject", "code", "question", "input", "actual", "token"} & set(records[0]))
            print("Opt-in, two requests, context reuse and redaction OK", flush=True)
        finally:
            self.send(url, method="DELETE")
        assert self.send(url) == {"enabled": False, "records": []}
        print("Erasure read-back OK", flush=True)

    def progress(self, write):
        state = self.send("/api/progress")
        assert state["status"]["62"] == "曾通过"
        history = self.send("/api/solutions/1")
        assert len(history["history"]) >= 1
        print("Existing synthetic progress and reference solution imported", flush=True)
        if write:
            draft = "def twoSum(nums, target):\n    return [0, 0]  # synthetic " + uuid4().hex[:8]
            data = {"id": 1, "lang": "python", "mode": "leetcode", "code": draft}
            saved = self.send("/api/progress/practice", {**data, "kind": "draft"})
            assert saved["saved"]
            read = self.send("/api/progress/practice?id=1&lang=python&mode=leetcode")
            assert read["code"] == draft + "\n"
            attempt = self.send(
                "/api/progress/practice",
                {
                    **data,
                    "kind": "run",
                    "scope": "full",
                    "passed": 0,
                    "total": 14,
                    "duration": 13,
                    "result": "答案错误",
                },
            )
            assert attempt["saved"] and attempt["attempt"]
            print("Draft and failed practice run persisted via Go", flush=True)
        else:
            read = self.send("/api/progress/practice?id=1&lang=python&mode=leetcode")
            assert "synthetic" in read["code"] and history["attempts"]
            print("Draft, previous progress and attempt recovered after restart", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("check", choices=("memory", "progress", "recover"))
    args = parser.parse_args()
    client = Demo()
    client.send("/api/companion/memory", status=401)
    client.login()
    if args.check == "memory":
        client.verify_memory()
    else:
        client.progress(args.check == "progress")
    client.send("/api/auth/logout", {}, method="POST")
    assert client.send("/api/session")["user"] is None
    print("Signed out. No real GitHub credentials used.")
