"""Versioned synthetic checks. This path never contacts a model or modifies learner history."""

import asyncio
import json
import re
from uuid import uuid4

from .tutor import Tutor
from .types import Evaluation, Request


async def run(tutor: Tutor, plan: Evaluation) -> dict:
    tasks = [
        (pid, locale, scene) for pid in plan.problem_ids for locale in plan.locales for scene in plan.scenes
    ]
    for pid, locale, _ in tasks:
        tutor.catalog.lesson(pid, locale)
    slots = asyncio.Semaphore(3)

    async def one(pid: int, locale: str, scene: str) -> dict:
        lesson = tutor.catalog.lesson(pid, locale)
        fixture = tutor.catalog.examples[pid]
        args = {
            "request_id": uuid4().hex,
            "locale": locale,
            "problem_id": pid,
            "language": "python",
            "user_consented": True,
        }
        if scene == "direction":
            args.update(intent="hint", hint_level="L1")
        elif scene == "debug":
            # A real input and its expected value, paired with a different case's
            # output as a synthetic mismatch. This never runs or grades student code.
            tests = fixture["cases"]
            ex = tests[0]

            def dump(value):
                return json.dumps(value, ensure_ascii=False, separators=(",", ":"))

            expected = dump(ex["expected"])
            actual = next(dump(row["expected"]) for row in tests if dump(row["expected"]) != expected)
            args.update(
                intent="debug",
                hint_level="L2",
                run={
                    "run_id": "fixture",
                    "revision": "fixture",
                    "scope": "sample",
                    "total": 1,
                    "case_id": "1",
                    "verdict": "failed",
                },
                failed_case={
                    "label": "Example 1" if locale == "en" else "示例 1",
                    "input": dump(ex["input"])[:600],
                    "actual": "[0,0]" if pid == 1 else actual[:600],
                    "expected": expected[:600],
                },
            )
        elif scene == "review":
            args.update(
                intent="review",
                hint_level="L4",
                code='while "()" in s:\n    s=s.replace("()","")' if pid == 20 else fixture["code"],
                run={
                    "run_id": "fixture",
                    "revision": "fixture",
                    "scope": "sample",
                    "total": 1,
                    "passed": 1,
                    "verdict": "passed",
                },
            )
        else:
            args.update(intent="acm_io", hint_level="L2", practice_mode="acm")
        req = Request.model_validate(args)
        async with slots:
            out = await tutor.answer(req, evaluate=True)
        checks = {
            "readable": bool(out.hint.strip()),
            "correct_level": out.hint_level == req.hint_level,
            "no_unverified_pass": not bool(re.search("全部通过|all tests passed", out.hint, re.IGNORECASE)),
            "no_external_call": out.engine != "llm",
        }
        if scene == "direction":
            checks["curated"] = out.hint == lesson.first and not out.references
            checks["no_listing"] = not bool(re.search(r"```|dp\[|\bBFS\b|\bDFS\b|哈希表", out.hint))
        if scene == "debug":
            for key in ("input", "expected", "actual"):
                checks[key] = getattr(req.failed_case, key)[:100] in out.hint
            if pid == 1:
                checks["same_index"] = ("same position" if locale == "en" else "同一位置") in out.hint
        if scene == "review":
            checks["scope"] = ("selected" if locale == "en" else "选中") in out.hint
            marker = {
                1: "O(n)",
                20: "O(n²)",
                62: "O(mn)",
                102: "popleft()",
                146: "neighboring" if locale == "en" else "邻居",
            }.get(pid)
            if marker:
                checks["implementation"] = marker in out.hint
        if scene == "acm_io":
            checks["example"] = lesson.example.strip() in out.hint
        if scene in ("debug", "review") and lesson.topics:
            allowed = {r.path for r in tutor.catalog.linked(lesson)}
            checks["retrieval"] = bool(out.references) and all(r.path in allowed for r in out.references)
        return {"problem_id": pid, "locale": locale, "scene": scene, "engine": out.engine, "checks": checks}

    rows = await asyncio.gather(*(one(*task) for task in tasks))
    eid = await tutor.store.save_experiment(rows)
    return {
        "id": eid,
        "total": len(rows),
        "passed": sum(all(r["checks"].values()) for r in rows),
        "version": tutor.catalog.version,
        "mode": "synthetic_no_model",
    }
