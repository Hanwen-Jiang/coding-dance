"""Smoke check for the disposable Compose stack after backend.sh test."""

import json
import time
import urllib.error
import urllib.request

ENDPOINT = "http://127.0.0.1:8810/v1/evaluations/from-activity"
HEADERS = {"Authorization": "Bearer local-development-step-token-only"}


def main():
    request = urllib.request.Request(ENDPOINT, method="POST", headers=HEADERS)
    deadline = time.monotonic() + 45
    while True:
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                result = json.load(response)
            break
        except urllib.error.HTTPError as exc:
            if exc.code != 409 or time.monotonic() >= deadline:
                raise
            time.sleep(0.5)
    assert result["mode"] == "synthetic_no_model"
    assert result["total"] == result["passed"] == 8, result
    assert result["sample"] == [{"problem_id": 1, "attempts": 1, "failures": 1}], result
    print("Go Kafka fixture -> one failed attempt -> 8 passing synthetic checks")


if __name__ == "__main__":
    main()
