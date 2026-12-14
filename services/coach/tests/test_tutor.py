from __future__ import annotations

import asyncio
import json
import os
from collections import Counter
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import grpc
import httpx
import pytest
from pydantic import ValidationError

from step_ai.app import create_app
from step_ai.catalog import Catalog, tokenize
from step_ai.config import Settings
from step_ai.consumer import project
from step_ai.model import Provider, messages
from step_ai.storage import Store
from step_ai.tutor import Tutor
from step_ai.types import Request, Search
from step_ai.v1 import coach_pb2 as pb
from step_ai.v1 import coach_pb2_grpc as rpc

ROOT = Path(__file__).resolve().parents[3]
TOKEN = "fixture-internal-service-only"
META = (("authorization", "Bearer " + TOKEN),)


@pytest.fixture(scope="session")
def catalog():
    return Catalog(ROOT)


def sample(**parts):
    return Request.model_validate(
        dict(
            {
                "request_id": uuid4().hex,
                "problem_id": 1,
                "locale": "en",
                "hint_level": "L2",
                "intent": "debug",
                "user_consented": True,
                "code": "seen[x] = i\nif target - x in seen:",
                "failed_case": {"actual": "[0,0]", "expected": "[1,2]", "input": "[3,2,4]"},
                "run": {
                    "run_id": "r1",
                    "revision": "v1",
                    "case_id": "case-a",
                    "scope": "sample",
                    "total": 3,
                    "passed": 1,
                    "verdict": "failed",
                },
            },
            **parts,
        )
    )


def test_catalog_is_bilingual_and_scoped(catalog):
    assert Counter((d.kind, d.locale) for d in catalog.docs) == {
        ("problem", "zh"): 100,
        ("problem", "en"): 100,
        ("topic", "zh"): 22,
        ("topic", "en"): 22,
    }
    for (pid, locale), lesson in catalog.lessons.items():
        assert lesson.first.endswith("?" if locale == "en" else "？")
        assert lesson.material("L1", "leetcode") == {"first_question": lesson.first}
        assert len(lesson.material("L2", "leetcode")["clues"]) == 1
        assert "reference_notes" not in lesson.material("L3", "leetcode")
        assert "reference_notes" in lesson.material("L4", "leetcode")
        assert lesson.path.endswith(f"/p/{pid}/")
    assert tokenize("哈希表") == ["哈希", "希表"]
    assert catalog.version == Catalog(ROOT).version
    with pytest.raises(LookupError):
        catalog.lesson(9999, "en")


def test_evidence_and_limits(catalog):
    req = sample()
    for change in (
        {"user_consented": False},
        {"subject": "raw-login"},
        {"code": "x" * 12001},
        {"run": None},
        {"history": [{"role": "system", "content": "unexpected"}]},
        {"run": {**req.run.model_dump(), "verdict": "passed"}},
        {"run": {**req.run.model_dump(), "trace": [{"step": 1, "line": 9, "event": "line"}]}},
    ):
        with pytest.raises(ValidationError):
            sample(**change)
    r = sample(hint_level="L1", history=[{"role": "assistant", "content": "old answer"}], subject="b" * 64)
    prompt = messages(r, catalog.lesson(1, "en"), "Step", [], None)
    assert len(prompt) == 2 and "old answer" not in str(prompt) and r.subject not in str(prompt)
    assert json.loads(prompt[-1]["content"])["full_pass"] is False
    assert "reference_notes" not in prompt[-1]["content"]
    with pytest.raises(ValueError):
        Settings(dsn="sqlite:///server.db")
    with pytest.raises(ValueError):
        Settings(dsn="postgres://unused", host="0.0.0.0")
    with pytest.raises(ValueError):
        Settings(dsn="postgres://unused", model_base="http://remote.invalid", model="model")


@pytest.mark.asyncio
async def test_real_http_adapter_with_local_fixture(catalog):
    settings = Settings(
        dsn="postgres://unused", model_base="http://127.0.0.1:8123/v1", model="unit", model_timeout=0.15
    )
    p = Provider(settings)
    await p.client.aclose()
    mode = "good"
    requests = []

    async def upstream(request):
        requests.append(json.loads(request.content))
        assert request.url.path == "/v1/chat/completions"
        if mode == "rate":
            return httpx.Response(429)
        if mode == "timeout":
            await asyncio.sleep(1)
        if mode == "malformed":
            return httpx.Response(200, json={"choices": []})
        text = {
            "good": "Are these two indices different?",
            "claim": "All tests passed!",
            "wrong_language": "这里确实是因为字典提前写入了错误的下标。",
            "wrong_line": "See line 89 for the cause.",
            "spoiler": "Use BFS.",
        }[mode]
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": json.dumps({"title": "Next step", "hint": text})}}],
                "usage": {"total_tokens": 97},
            },
        )

    p.client = httpx.AsyncClient(transport=httpx.MockTransport(upstream))
    try:
        for mode, reason in (
            ("good", ""),
            ("rate", "rate_limited"),
            ("timeout", "timeout"),
            ("malformed", "invalid_response"),
            ("claim", "unsupported_claim"),
            ("wrong_language", "locale_mismatch"),
            ("wrong_line", "unsupported_claim"),
            ("spoiler", "level_mismatch"),
        ):
            req = sample(hint_level="L1" if mode == "spoiler" else "L2")
            result = await p.complete(messages(req, catalog.lesson(1, "en"), "Step", [], None), req)
            assert result.reason == reason
            if mode == "good":
                assert result.answer.hint.startswith("Are") and result.tokens == 97
        assert len(requests) == 8
    finally:
        await p.close()


@pytest.fixture
async def db(catalog):
    dsn = os.environ.get("TEST_STEP_DATABASE_URL")
    if not dsn:
        pytest.skip("Set TEST_STEP_DATABASE_URL to a disposable database for PostgreSQL and gRPC tests")
    store = Store(dsn, catalog)
    await store.start()
    try:
        await store.bootstrap()
        yield store
    finally:
        await store.close()


@pytest.mark.asyncio
async def test_search_and_full_curriculum(db):
    assert await db.ready()
    await db.bootstrap()
    for query, locale, path in [
        ("两数之和", "zh", "/p/1/"),
        ("Two Sum", "en", "/en/p/1/"),
        ("层序遍历", "zh", "/p/102/"),
        ("Binary Search", "en", "/en/learn/binary-search/"),
        ("哈希表", "zh", "/learn/hash-table/"),
    ]:
        rows = await db.search(Search(query=query, locale=locale, limit=4))
        assert path in {r["path"] for r in rows}, rows
        assert all(r["path"].startswith("/en/") == (locale == "en") for r in rows)
    assert not await db.search(Search(query="???"))
    async with db.pool.connection() as conn:
        actual = await (
            await conn.execute(
                """
        SELECT count(*) n, min(vector_dims(embedding)) dims FROM step_ai.catalog WHERE version=%s
        """,
                (db.catalog.version,),
            )
        ).fetchone()
        assert actual == {"n": 244, "dims": 384}


@pytest.mark.asyncio
async def test_preference_deletion_race_and_dedupe(db):
    subject = uuid4().hex * 2
    other = uuid4().hex * 2
    req = sample(subject=subject)
    provider = Provider(Settings(dsn="postgres://unused"))
    tutor = Tutor(db, provider)
    try:
        assert not (await db.memory(subject, "read"))["enabled"]
        await tutor.answer(req)
        assert not await db.recall(subject)
        assert (await db.memory(subject, "enable"))["enabled"]
        old = await db.recall(subject)
        req = sample(subject=subject)
        one = await tutor.answer(req)
        assert one.references and not one.memory_used
        await asyncio.gather(*(tutor.answer(req) for _ in range(5)))
        rows = await db.recall(subject)
        assert rows.records[0]["requests"] == 1
        assert (await tutor.answer(sample(subject=subject))).memory_used
        assert not await db.recall(other)
        assert not (await db.memory(subject, "erase"))["enabled"]
        await db.memory(subject, "enable")
        assert (await db.recall(subject)).epoch != old.epoch
        stale = sample(subject=subject)
        await db.record(stale, one, old, "wrong_answer", 2, "", 0)
        assert not (await db.recall(subject)).records
        assert not (await db.memory(subject, "erase"))["records"]
        async with db.pool.connection() as conn:
            data = await (
                await conn.execute("SELECT * FROM step_ai.generation WHERE request_id=%s", (req.request_id,))
            ).fetchone()
            for forbidden in ("subject", "code", "question", "failed_case", "trace", "answer", "prompt"):
                assert forbidden not in data
            assert data["engine"] == "context_coach" and data["reason"] == "not_configured"
    finally:
        await provider.close()


@pytest.mark.asyncio
async def test_projection_is_idempotent(db):
    key = uuid4().hex
    data = {
        "v": 1,
        "event_id": key,
        "kind": "practice.run",
        "problem_id": 62,
        "scope": "full",
        "outcome": "wrong",
        "duration_ms": 4,
        "at": "2026-12-01T22:00:00Z",
    }
    record = SimpleNamespace(
        topic="test", partition=1, offset=1, key=key.encode(), value=json.dumps(data).encode()
    )
    assert sorted(await asyncio.gather(project(db, record), project(db, record))) == ["counted", "duplicate"]
    record.value = b"malformed"
    assert await project(db, record) == "rejected"
    async with db.pool.connection() as conn:
        row = await (
            await conn.execute(
                "SELECT events FROM step_ai.activity WHERE day='2026-12-02' AND problem_id=62 AND outcome='wrong'"
            )
        ).fetchone()
        assert row["events"] > 0
    await db.prune(30)


@pytest.mark.asyncio
async def test_grpc_and_fastapi(db):
    metrics_token = "metrics-fixture-for-unit-tests"
    cfg = Settings(
        dsn=os.environ["TEST_STEP_DATABASE_URL"], token=TOKEN, grpc_port=0, metrics_token=metrics_token
    )
    app = create_app(cfg)
    async with app.router.lifespan_context(app):
        async with grpc.aio.insecure_channel(f"127.0.0.1:{app.state.grpc_port}") as channel:
            client = rpc.TutorStub(channel)
            with pytest.raises(grpc.aio.AioRpcError) as denied:
                await client.Status(pb.StatusRequest())
            assert denied.value.code() == grpc.StatusCode.UNAUTHENTICATED
            status = await client.Status(pb.StatusRequest(), metadata=META)
            assert status.ready and not status.model_configured
            req = sample()
            reply = await client.Coach(pb.CoachRequest(**req.model_dump(exclude_none=True)), metadata=META)
            assert reply.request_id == req.request_id and reply.references[0].path == "/en/learn/hash-table/"
            with pytest.raises(grpc.aio.AioRpcError) as denied:
                await client.Coach(pb.CoachRequest(problem_id=1), metadata=META)
            assert denied.value.code() == grpc.StatusCode.PERMISSION_DENIED
            summary = await client.Analyze(
                pb.ReviewRequest(
                    locale="en",
                    user_consented=True,
                    submissions=[
                        pb.Submission(problem_id=1, attempt_id="a", status="wrong_answer"),
                        pb.Submission(problem_id=1, attempt_id="a", status="wrong_answer"),
                        pb.Submission(problem_id=20, attempt_id="b", status="accepted"),
                    ],
                ),
                metadata=META,
            )
            assert summary.total == 2 and summary.accepted == 1
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://local") as http:
            assert (await http.get("/readyz")).status_code == 200
            assert (await http.get("/metrics")).status_code == 401
            http.headers["Authorization"] = "Bearer " + metrics_token
            assert (await http.get("/metrics")).status_code == 200
            assert (await http.get("/v1/report")).status_code == 401
            http.headers["Authorization"] = "Bearer " + TOKEN
            assert (await http.get("/metrics")).status_code == 401
            assert (await http.post("/v1/search", json={"query": "树", "limit": 200})).status_code == 422
            search = await http.post("/v1/search", json={"query": "Two Sum", "locale": "en"})
            assert search.json()["matches"][0]["path"] == "/en/p/1/"
            run = await http.post("/v1/evaluations", json={"problem_ids": [1, 20, 62, 102, 146]})
            assert run.json()["passed"] == run.json()["total"] == 40
            detail = await http.get("/v1/evaluations/" + run.json()["id"])
            assert len(detail.json()["results"]) == 40
            assert (await http.get("/v1/report?days=91")).status_code == 422
            assert (await http.post("/v1/evaluations", json={"problem_ids": [9999]})).status_code == 404
            assert (await http.get("/v1/report")).json()["inference"]


@pytest.mark.parametrize(
    "pid,code,marker",
    [
        (1, "for i in range(len(nums)):\n    for j in range(i + 1, len(nums)):\n        pass", "n(n−1)/2"),
        (1, "seen = {}\nif target - x in seen:\n    return True", "O(n)"),
        (20, 'while "()" in s:\n    s = s.replace("()", "")', "O(n²)"),
        (102, "q.pop(0)", "O(n²)"),
        (102, "q.popleft()", "O(w)"),
        (146, "cache = OrderedDict()", "recency"),
        (62, "return math.comb(m+n-2, m-1)", "binomial"),
        (62, "grid[i][j] = 3", "O(mn)"),
        (105, "left = values[:pivot]", "copies"),
        (46, "yield next_item", "yield"),
        (70, "def steps(n):\n    return steps(n - 1)", "recursive"),
        (20, "while x:", "cannot parse"),
    ],
)
def test_cost_depends_on_implementation(pid, code, marker, catalog):
    from step_ai.tutor import rule

    req = sample(problem_id=pid, intent="review", code=code, hint_level="L4")
    review = rule(req, catalog.lesson(pid, "en"))
    assert marker in review.hint and "selected" in review.hint
    partial = req.model_copy(update={"code_truncated": True})
    assert "Only part" in rule(partial, catalog.lesson(pid, "en")).hint


def test_diagnostics_use_observed_evidence(catalog):
    from step_ai.diagnosis import explain
    from step_ai.review import feedback
    from step_ai.tutor import rule

    assert "O(n²)" not in feedback(sample(problem_id=20, code='# while s: s = s.replace("()", "")'))
    literal = sample(code="return [0,0]")
    why = explain(literal, catalog.lesson(1, "en"))
    assert "fixed pair" in why and "insertion" not in why
    assert "insertion" in explain(sample(), catalog.lesson(1, "en"))
    followup = sample(history=[{"role": "assistant", "content": why}])
    assert "reorder" in explain(followup, catalog.lesson(1, "en"))
    for pid, expected, actual, marker in [
        (102, "[[1],[2,3]]", "[[1],[2]]", "Level 2"),
        (146, "[null,null,3]", "[null,null,-1]", "Output 3"),
        (62, "3", "0", "one column"),
        (20, "true", "false", "closing bracket"),
    ]:
        req = sample(problem_id=pid, failed_case={"expected": expected, "actual": actual})
        assert marker in explain(req, catalog.lesson(pid, "en"))
    acm = sample(
        intent="acm_io", practice_mode="acm", failed_case={"expected": "2\n0 1\n", "actual": "0 1\n"}
    )
    assert "element count" in rule(acm, catalog.lesson(1, "en")).hint
    assert "indices" not in rule(acm, catalog.lesson(102, "en")).hint


@pytest.mark.asyncio
async def test_full_corpus_without_model_or_learner_mutations(db):
    from step_ai.evaluate import run
    from step_ai.types import Evaluation

    cfg = Settings(dsn="postgres://unused", model_base="http://127.0.0.1:1/v1", model="never-call")
    provider = Provider(cfg)

    async def forbidden(*args):
        raise AssertionError("Evaluation cannot contact the model")

    provider.complete = forbidden
    tutor = Tutor(db, provider)
    try:
        result = await run(tutor, Evaluation(problem_ids=sorted(db.catalog.examples)))
        assert result["passed"] == result["total"] == 800
        assert result["mode"] == "synthetic_no_model"
        detail = await db.experiment(result["id"])
        assert len(detail["results"]) == 800
        assert all(row["engine"] in ("curriculum", "context_coach") for row in detail["results"])
    finally:
        await provider.close()


@pytest.mark.asyncio
async def test_answer_survives_storage_outage(catalog):
    async def unavailable(*args):
        raise TimeoutError()

    store = SimpleNamespace(catalog=catalog, search=unavailable, recall=unavailable, record=unavailable)
    provider = Provider(Settings(dsn="postgres://unused"))
    try:
        reply = await Tutor(store, provider).answer(sample(subject="a" * 64))
        assert reply.source == "step_rules" and not reply.memory_used and not reply.references
        assert "same position" in reply.hint
    finally:
        await provider.close()


@pytest.mark.asyncio
async def test_pruning_erases_old_details_and_preserves_consent(db):
    subject = uuid4().hex * 2
    await db.memory(subject, "enable")
    provider = Provider(Settings(dsn="postgres://unused"))
    try:
        req = sample(subject=subject)
        await Tutor(db, provider).answer(req)
        async with db.pool.connection() as conn:
            await conn.execute(
                "UPDATE step_ai.generation SET created_at=now()-interval '31 days' WHERE request_id=%s",
                (req.request_id,),
            )
            await conn.execute(
                "UPDATE step_ai.review SET updated_at=now()-interval '31 days' WHERE subject=%s", (subject,)
            )
        await db.prune(30)
        assert await db.memory(subject, "read") == {"enabled": True, "records": []}
        async with db.pool.connection() as conn:
            assert not await (
                await conn.execute("SELECT 1 FROM step_ai.generation WHERE request_id=%s", (req.request_id,))
            ).fetchone()
    finally:
        await db.memory(subject, "erase")
        await provider.close()


def test_quick_replies_cannot_replace_the_answer(catalog):
    """Regression from the three approved December preview trials. No network calls."""
    from step_ai.model import issue
    from step_ai.tutor import rule
    from step_ai.types import Answer

    code = 'while "()" in s:\n    s=s.replace("()","")'
    review = sample(
        problem_id=20,
        intent="review",
        hint_level="L4",
        code=code,
        question="Worst-case time complexity across all passes?",
    )
    vague = Answer(
        title="Time Complexity Analysis",
        hint="Nested replacements",
        next_steps=["Analyze loop iterations"],
        quick_replies=["O(n^2) time", "O(n) space"],
    )
    assert issue(vague, review) == "invalid_response"
    assert "O(n²)" in rule(review, catalog.lesson(20, "en")).hint
    assert not issue(
        Answer(title="Worst case", hint="Rebuilding a string for each nested pair costs O(n²)."), review
    )
    io = sample(
        locale="zh",
        intent="acm_io",
        practice_mode="acm",
        failed_case={"expected": "2\n0 1\n", "actual": "0 1\n"},
    )
    assert issue(Answer(title="输出格式调整", hint="检查输出格式"), io) == "invalid_response"
    assert "第一行" in rule(io, catalog.lesson(1, "zh")).hint
    assert not issue(Answer(title="输出", hint="第一行应先输出元素个数。"), io)


@pytest.mark.asyncio
async def test_metered_preview_never_spends_for_rehearsals_or_exhausted_budget(db):
    relay = {
        "dsn": "postgres://unused",
        "model_base": "https://step-model-preview.codingdance.cn/v1",
        "model": "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        "model_key": "synthetic-relay-client",
        "model_access_id": "fixture-client",
        "model_access_secret": "fixture-access-secret",
        "preview_metered": True,
    }
    with pytest.raises(ValueError):
        Settings(**{**relay, "model_base": "https://different.invalid/v1"})
    with pytest.raises(ValueError):
        Settings(**{**relay, "preview_metered": False})
    provider = Provider(Settings(**relay))
    await provider.client.aclose()
    posts = []
    balance = 1

    async def proxy(request):
        nonlocal balance
        assert request.headers["CF-Access-Client-Id"] == "fixture-client"
        assert request.headers["CF-Access-Client-Secret"] == "fixture-access-secret"
        assert request.headers["Authorization"] == "Bearer synthetic-relay-client"
        if request.url.path == "/v1/budget":
            return httpx.Response(200, json={"limit": 20, "remaining": balance})
        assert request.url.path == "/v1/chat/completions"
        header = {"X-Step-Limit": "20", "X-Step-Remaining": "0"}
        if balance == 0:
            return httpx.Response(429, headers=header, json={"error": "budget_exhausted"})
        posts.append(request.headers["X-Request-ID"])
        balance -= 1
        return httpx.Response(
            200,
            headers=header,
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {"title": "Check indices", "hint": "Can a pair use the same index twice?"}
                            )
                        }
                    }
                ],
                "usage": {"total_tokens": 200},
            },
        )

    provider.client = httpx.AsyncClient(transport=httpx.MockTransport(proxy))
    tutor = Tutor(db, provider)
    try:
        assert await provider.available()
        assert (await tutor.answer(sample())).engine == "context_coach"
        assert (
            await tutor.answer(sample(preview_inference=True, intent="hint", hint_level="L1"))
        ).engine == "curriculum"
        assert (await tutor.answer(sample(preview_inference=True), evaluate=True)).engine == "context_coach"
        assert not posts
        req = sample(preview_inference=True)
        answer = await tutor.answer(req)
        assert answer.engine == "llm" and answer.model_remaining == 0
        assert not await provider.available()
        blocked = await tutor.answer(sample(preview_inference=True))
        assert blocked.engine == "context_coach" and blocked.fallback_reason == "budget_exhausted"
        assert blocked.model_remaining == 0 and len(posts) == 1
        assert pb.CoachReply(**blocked.model_dump(exclude_none=True)).HasField("model_remaining")
        assert not pb.CoachReply().HasField("model_remaining")
    finally:
        await provider.close()
