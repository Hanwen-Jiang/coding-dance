"""verl custom_reward_function adapter for Coding Dance :18090 Batch Verifier."""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any

RLVR_ROOT = Path(__file__).resolve().parents[1]
if str(RLVR_ROOT) not in sys.path:
    sys.path.insert(0, str(RLVR_ROOT))

from rewards import CodingDanceRewardEngine

_ENGINE: CodingDanceRewardEngine | None = None


def _get_engine() -> CodingDanceRewardEngine:
    global _ENGINE
    if _ENGINE is None:
        url = os.environ.get("CD_VERIFIER_URL", "http://127.0.0.1:18090/v1/batch-verify")
        mode = os.environ.get("CD_REWARD_MODE", "shaped")
        _ENGINE = CodingDanceRewardEngine(
            reward_mode=mode,
            verifier_url=url,
            timeout_ms=int(os.environ.get("CD_CASE_TIMEOUT_MS", "2000")),
            total_ms=int(os.environ.get("CD_ITEM_TOTAL_MS", "6000")),
            memory_mb=int(os.environ.get("CD_MEMORY_MB", "512")),
            num_generations=int(os.environ.get("CD_NUM_GENERATIONS", "8")),
        )
    return _ENGINE


def _unpack_meta(ground_truth: Any, extra_info: dict[str, Any] | None) -> tuple[str, str, str, str]:
    meta: dict[str, Any] = {}
    if isinstance(ground_truth, str) and ground_truth.strip().startswith("{"):
        try:
            meta.update(json.loads(ground_truth))
        except Exception:
            pass
    elif isinstance(ground_truth, dict):
        meta.update(ground_truth)
    if isinstance(extra_info, dict):
        meta.update(extra_info)

    pid = str(meta.get("problem_id", "inline"))
    mode = str(meta.get("mode", "leetcode"))
    sig = meta.get("sig_json", "")
    if isinstance(sig, dict):
        sig = json.dumps(sig, ensure_ascii=False)
    cases = meta.get("cases_json", "")
    if isinstance(cases, list):
        cases = json.dumps(cases, ensure_ascii=False)
    return pid, mode, str(sig), str(cases)


def compute_score(
    data_source: str,
    solution_str: str,
    ground_truth: Any,
    extra_info: dict[str, Any] | None = None,
    **kwargs: Any,
) -> float:
    """Single-item verl compute_score entrypoint."""
    pid, mode, sig_json, cases_json = _unpack_meta(ground_truth, extra_info)
    engine = _get_engine()
    rewards = engine.score_batch(
        completions=[solution_str],
        problem_id=[pid],
        mode=[mode],
        sig_json=[sig_json],
        cases_json=[cases_json],
    )
    return float(rewards[0])


def compute_score_batch(
    data_sources: list[str],
    solution_strs: list[str],
    ground_truths: list[Any],
    extra_infos: list[dict[str, Any] | None] | None = None,
    **kwargs: Any,
) -> list[float]:
    """Batched verl reward entrypoint minimizing HTTP roundtrips."""
    n = len(solution_strs)
    infos = extra_infos or [None] * n
    pids: list[str] = []
    modes: list[str] = []
    sigs: list[str] = []
    cases_l: list[str] = []
    for gt, info in zip(ground_truths, infos, strict=True):
        pid, mode, sig_json, cases_json = _unpack_meta(gt, info)
        pids.append(pid)
        modes.append(mode)
        sigs.append(sig_json)
        cases_l.append(cases_json)
    engine = _get_engine()
    return engine.score_batch(
        completions=solution_strs,
        problem_id=pids,
        mode=modes,
        sig_json=sigs,
        cases_json=cases_l,
    )
