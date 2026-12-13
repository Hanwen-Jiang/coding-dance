"""Run from the synthetic fixture pod. A single test origin shares one window across the two replicas."""

import json
import math
import os
import socket
from time import perf_counter
from urllib.error import HTTPError
from urllib.request import Request, urlopen

assert os.environ.get("PREVIEW_NAMESPACE") == "coding-dance-preview"
hosts = sorted({addr[4][0] for addr in socket.getaddrinfo("metrics-api", 8788, family=socket.AF_INET)})
assert len(hosts) == 2, "The two API endpoints must both be ready"
times = []
accepted = [0, 0]
for i in range(31):
    pod = i % 2
    body = json.dumps(
        {
            "problem_id": "1",
            "locale": "zh",
            "user_consented": True,
            "intent": "hint",
            "consent_mode": "on_demand",
            "hint_level": "L2",
        }
    ).encode()
    request = Request(
        f"http://{hosts[pod]}:8788/api/companion/hint-reveal",
        data=body,
        headers={"Content-Type": "application/json", "Origin": os.environ["PREVIEW_ORIGIN"]},
    )
    t0 = perf_counter()
    try:
        with urlopen(request, timeout=5) as r:
            result = json.load(r)
            assert result.get("source") == "step_rules" and result.get("references")
            assert i < 30
            times.append(1000 * (perf_counter() - t0))
            accepted[pod] += 1
    except HTTPError as exc:
        assert i == 30 and exc.code == 429, (i + 1, exc.code)
        print("Request 31 returned 429 across replicas")
assert accepted == [15, 15]
print("Accepted per Go replica", accepted)
print(
    "Sequential L2 preview requests, no model. p50 / p95 in ms:",
    [round(sorted(times)[math.ceil(q * len(times)) - 1], 2) for q in (0.50, 0.95)],
)
