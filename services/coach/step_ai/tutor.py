"""One evidence-driven tutor workflow, shared by gRPC, HTTP and the model-free evaluator."""

from __future__ import annotations

import asyncio
import logging
from collections import Counter
from time import perf_counter

import psycopg
from prometheus_client import Counter as Metric
from prometheus_client import Histogram
from psycopg_pool import PoolTimeout, TooManyRequests

from .catalog import Lesson
from .diagnosis import explain
from .model import Provider, messages
from .review import feedback
from .storage import Store
from .types import Answer, History, Reference, Reply, Request, Search

log = logging.getLogger(__name__)
replies = Metric("step_replies_total", "Tutor outcomes", ["intent", "engine", "reason"])
seconds = Histogram("step_reply_seconds", "Time until a tutor reply", ["engine"])
reported_tokens = Metric(
    "step_reported_tokens_total", "Provider-reported tokens, including filtered replies", ["outcome"]
)
retrieval = Metric("step_retrieval_total", "Lesson retrieval outcomes", ["outcome"])
write_errors = Metric("step_persistence_errors_total", "Non-blocking persistence failures", ["operation"])
DB_ERRORS = (psycopg.Error, PoolTimeout, TooManyRequests, TimeoutError)


def category(req: Request) -> str:
    if not req.run:
        return "unverified"
    if req.run.verdict != "failed":
        return "passed" if req.run.full_pass else "partial"
    if req.intent == "acm_io":
        return "io"
    err = req.failed_case.error.lower() if req.failed_case else ""
    if "timeout" in err or "time limit" in err or "超时" in err:
        return "timeout"
    return "runtime" if err else "wrong_answer"


def rule(req: Request, lesson: Lesson) -> Answer:
    en = req.locale == "en"
    case = req.failed_case
    title = lesson.title
    step = "Try the smallest example." if en else "先手推最小的示例。"
    hint = lesson.first
    if req.intent == "acm_io":
        row = case.expected.strip().splitlines() if case else []
        if (
            lesson.id == 1
            and case
            and len(row) > 1
            and row[0].isdigit()
            and case.actual.strip().splitlines() == row[1:]
        ):
            hint = (
                f"The first line needs the element count `{row[0]}`. Print the indices on the next line."
                if en
                else f"第一行缺少元素个数 `{row[0]}`。换行后再输出下标。"
            )
        else:
            hint = lesson.acm + "\n" + ("Example output" if en else "示例输出") + "\n" + lesson.example
        step = "Check the line breaks before rerunning." if en else "逐行核对，再运行这一例。"
    elif req.intent == "debug":
        if case is None:
            hint = (
                "Select a failing case from the current run first."
                if en
                else "请先运行当前代码，再选中失败用例。"
            )
        else:
            facts = [case.label or ("Selected case" if en else "选中用例")]
            if case.input:
                facts.append(("Input " if en else "输入 ") + case.input[:100])
            if case.error:
                facts.append(case.error.splitlines()[-1][:160])
            else:
                facts.append(
                    ("Expected " if en else "期望 ")
                    + case.expected[:100]
                    + (" · Got " if en else " · 实际 ")
                    + case.actual[:100]
                )
            if req.run and req.run.trace:
                key = next((f for f in req.run.trace if f.event == "exception"), None) or next(
                    (f for f in reversed(req.run.trace) if f.changes), req.run.trace[-1]
                )
                evidence = ", ".join(f"{v.name}={v.value}" for v in key.changes[:2])
                at = {
                    "line": ("Before line ", "执行前 · 第 "),
                    "exception": ("Exception at line ", "异常时 · 第 "),
                    "return": ("Returning at line ", "返回时 · 第 "),
                }[key.event][0 if en else 1]
                facts.append(
                    at + str(key.line) + ("" if en else " 行") + (" · " + evidence if evidence else "")
                )
                if req.run.truncated:
                    facts.append("Partial trace" if en else "轨迹已截断")
            why = explain(req, lesson)
            hint = "\n".join(facts) + "\n\n" + why
            step = "Rerun the same input after one change." if en else "一次只改一处，再跑同一组输入。"
    elif req.intent == "review":
        hint = feedback(req)
        if req.run:
            if req.run.verdict in ("passed", "failed"):
                hint += f"\n{req.run.passed}/{req.run.total}" + (
                    (" tests passed in the full run." if en else "，本次运行范围为全量测试。")
                    if req.run.scope == "full"
                    else (
                        " selected tests passed. This only covers the selected cases."
                        if en
                        else "，这里只核对了选中的用例。"
                    )
                )
            else:
                hint += (
                    "\nThere is no complete verdict for this version."
                    if en
                    else "\n这一版还没有完整的判题结果。"
                )
        step = "Test the worst-case input." if en else "用最坏情况构造一组输入验证。"
    elif req.hint_level != "L1":
        if req.hint_level == "L4":
            hint = "\n".join(lesson.points[:3]) or lesson.intro
        else:
            hint = "\n".join(lesson.hints[: 1 if req.hint_level == "L2" else 3])
    return Answer(title=title, hint=hint, next_steps=[step])


class Tutor:
    def __init__(self, store: Store, provider: Provider):
        self.store = store
        self.provider = provider
        self.catalog = store.catalog

    async def answer(self, req: Request, *, evaluate: bool = False) -> Reply:
        start = perf_counter()
        lesson = self.catalog.lesson(req.problem_id, req.locale)
        first = req.hint_level == "L1" and req.intent == "hint"
        links = []
        recall = None
        if not evaluate and req.subject:
            try:
                async with asyncio.timeout(0.35):
                    recall = await self.store.recall(req.subject)
            except DB_ERRORS:
                write_errors.labels("read_memory").inc()
        if req.hint_level != "L1" and req.intent != "acm_io":
            try:
                async with asyncio.timeout(0.7):
                    hits = await self.store.search(
                        Search(
                            query=(req.question or lesson.topic)[:160],
                            kind="topic",
                            limit=2,
                            locale=req.locale,
                        ),
                        lesson,
                    )
                links = [h for h in hits if h["related"]]
                if not evaluate:
                    retrieval.labels("hit" if links else "empty").inc()
            except DB_ERRORS:
                if not evaluate:
                    retrieval.labels("unavailable").inc()
                    write_errors.labels("search").inc()
        memory = None
        if recall and req.hint_level != "L1":
            recent = [
                r
                for r in recall.records
                if r["problem_id"] == req.problem_id
                or (
                    (r["problem_id"], req.locale) in self.catalog.lessons
                    and self.catalog.lesson(r["problem_id"], req.locale).topic == lesson.topic
                )
            ]
            if recent:
                memory = {
                    "previous_requests": sum(r["requests"] for r in recent),
                    "recent_categories": [r["latest_category"] for r in recent[:3]],
                }
        completion = None
        use_model = not self.provider.settings.preview_metered or req.preview_inference
        if not first and not evaluate and use_model and self.provider.settings.model_base:
            context = messages(req, lesson, self.catalog.names[req.locale], links, memory)
            completion = await self.provider.complete(context, req)
        if completion and completion.answer:
            answer = completion.answer
            engine, source, reason = "llm", "step_model", ""
        else:
            answer = rule(req, lesson)
            engine, source = ("curriculum", "step_library") if first else ("context_coach", "step_rules")
            reason = "" if first or evaluate else (completion.reason if completion else "not_configured")
            if memory and req.intent == "debug" and memory["recent_categories"][0] == category(req):
                answer.next_steps = [
                    "Compare the first differing step with your previous attempt."
                    if req.locale == "en"
                    else "这一类问题上次也出现过。对比两次尝试中最早出现差异的步骤。"
                ]
        refs = [Reference(label=h["label"], path=h["path"]) for h in links]
        out = Reply(
            **answer.model_dump(),
            engine=engine,
            source=source,
            hint_level=req.hint_level,
            request_id=req.request_id,
            fallback_reason=reason,
            model_remaining=completion.remaining if completion else None,
            references=refs,
            memory_used=bool(
                memory
                and (
                    engine == "llm"
                    or req.intent == "debug"
                    and memory["recent_categories"][0] == category(req)
                )
            ),
        )
        if not evaluate:
            elapsed = perf_counter() - start
            seconds.labels(engine).observe(elapsed)
            replies.labels(req.intent, engine, reason or "none").inc()
            if completion and completion.tokens:
                reported_tokens.labels("accepted" if completion.answer else "filtered").inc(completion.tokens)
            try:
                async with asyncio.timeout(0.45):
                    await self.store.record(
                        req,
                        out,
                        recall,
                        category(req),
                        round(elapsed * 1000),
                        self.provider.settings.model
                        if completion and completion.reason != "budget_exhausted"
                        else "",
                        completion.tokens if completion else 0,
                    )
            except DB_ERRORS:
                write_errors.labels("record").inc()
                log.warning("Tutor analytics unavailable")
        return out

    def analyze(self, req: History):
        en = req.locale == "en"
        seen = set()
        accepted = 0
        errors = Counter()
        topics = Counter()
        for sub in req.submissions:
            lesson = self.catalog.lesson(sub.problem_id, req.locale)
            key = (sub.problem_id, sub.attempt_id)
            if sub.attempt_id and key in seen:
                continue
            seen.add(key)
            if sub.status == "accepted":
                accepted += 1
                continue
            category = sub.error_type or sub.status
            errors[
                category
                if category in ("tle", "runtime_error", "compile_error", "approach_blocked")
                else "wrong_answer"
            ] += 1
            topics[lesson.topic] += 1
        drills = [
            {
                "focus_tag": tag,
                "goal": ("Write two boundary cases before coding." if en else "动笔前先写两组边界用例。"),
                "recommended_level": "L2",
            }
            for tag, _ in topics.most_common(3)
        ]
        recs = [
            (
                "Compare the first failing step across attempts."
                if en
                else "对比几次尝试，找到最早发生偏差的步骤。"
            )
            if errors
            else ("Retry later without hints." if en else "隔一天关掉提示再独立做一次。")
        ]
        return {
            "total": accepted + sum(errors.values()),
            "accepted": accepted,
            "error_breakdown": dict(errors),
            "recommendations": recs,
            "suggested_drills": drills,
        }
