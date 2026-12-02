#!/home/hanwen/ml-lab/.venv-vllm/bin/python
"""Offline Holdout & LiveCodeBench v6 evaluation via on-demand vLLM :18000 + :18090 Verifier.

Must be invoked via:
  ML_TRACK=track2-coding-dance /home/hanwen/ml-lab/bin/with-gpu-lock.sh \
    /home/hanwen/ml-lab/.venv-vllm/bin/python tools/rlvr/eval_rlvr.py ...
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

os.environ.setdefault("HF_HOME", "/home/hanwen/ml-lab/hf-cache")
os.environ.setdefault("HUGGINGFACE_HUB_CACHE", "/home/hanwen/ml-lab/hf-cache/hub")
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

import httpx
from openai import OpenAI


def load_table_rows(path: Path) -> list[dict[str, Any]]:
    if path.suffix == ".json":
        return json.loads(path.read_text(encoding="utf-8"))
    try:
        import pyarrow.parquet as pq

        return pq.read_table(path).to_pylist()
    except ModuleNotFoundError:
        train_py = "/home/hanwen/ml-lab/.venv-train/bin/python"
        raw = subprocess.check_output(
            [
                train_py,
                "-c",
                "import json, sys, pyarrow.parquet as pq; print(json.dumps(pq.read_table(sys.argv[1]).to_pylist(), ensure_ascii=False))",
                str(path),
            ],
            text=True,
        )
        return json.loads(raw)

RLVR_DIR = Path(__file__).resolve().parent
if str(RLVR_DIR) not in sys.path:
    sys.path.insert(0, str(RLVR_DIR))

from rewards import CodingDanceRewardEngine

VLLM_BIN = "/home/hanwen/ml-lab/.venv-vllm/bin/vllm"
DEFAULT_RUN_ROOT = Path("/home/hanwen/ml-lab/runs/track2-coding-dance")
DEFAULT_REPORT_PATH = RLVR_DIR / "results" / "eval_report.json"


def query_nvidia_used_mb() -> int:
    out = subprocess.check_output(
        ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
        text=True,
    )
    return int(out.strip().splitlines()[0].strip())


def is_port_open(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.5)
        return sock.connect_ex((host, port)) == 0


def terminate_process_group(proc: subprocess.Popen[bytes] | subprocess.Popen[str]) -> None:
    if proc.poll() is not None:
        return
    try:
        pgid = os.getpgid(proc.pid)
    except ProcessLookupError:
        return
    try:
        os.killpg(pgid, signal.SIGTERM)
    except ProcessLookupError:
        return

    deadline = time.monotonic() + 20.0
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            return
        time.sleep(0.5)
    try:
        os.killpg(pgid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    proc.wait(timeout=30)


def generate_for_row(
    client: OpenAI,
    model_id: str,
    messages: list[dict[str, str]],
    max_tokens: int,
    n_samples: int,
) -> tuple[str, list[str]]:
    g_resp = client.chat.completions.create(
        model=model_id,
        messages=messages,
        max_tokens=max_tokens,
        temperature=0.0,
        n=1,
    )
    greedy = g_resp.choices[0].message.content or ""

    s_resp = client.chat.completions.create(
        model=model_id,
        messages=messages,
        max_tokens=max_tokens,
        temperature=0.6,
        top_p=0.95,
        n=n_samples,
    )
    samples = [c.message.content or "" for c in s_resp.choices]
    return greedy, samples


def evaluate_dataset_model(
    client: OpenAI,
    engine: CodingDanceRewardEngine,
    model_alias: str,
    model_id: str,
    rows: list[dict[str, Any]],
    max_tokens: int,
    n_samples: int,
    concurrency: int = 4,
) -> dict[str, Any]:
    t0 = time.monotonic()

    def _run_one(row: dict[str, Any]) -> tuple[str, list[str]]:
        return generate_for_row(client, model_id, row["prompt"], max_tokens, n_samples)

    with ThreadPoolExecutor(max_workers=concurrency) as pool:
        gens = list(pool.map(_run_one, rows))

    greedy_texts = [g for g, _ in gens]
    sample_texts = [s for _, ss in gens for s in ss]

    pids = [str(r["problem_id"]) for r in rows]
    modes = [str(r.get("mode", "leetcode")) for r in rows]
    sigs = [str(r.get("sig_json", "")) for r in rows]
    cases_l = [str(r.get("cases_json", "")) for r in rows]

    # Verify greedy completions in batches of 32
    greedy_bds = []
    for start in range(0, len(rows), 32):
        end = start + 32
        engine.score_batch(
            completions=greedy_texts[start:end],
            problem_id=pids[start:end],
            mode=modes[start:end],
            sig_json=sigs[start:end],
            cases_json=cases_l[start:end],
        )
        greedy_bds.extend(engine.last_breakdowns)

    # Verify sampled completions in batches of 64
    rep_pids = [p for p in pids for _ in range(n_samples)]
    rep_modes = [m for m in modes for _ in range(n_samples)]
    rep_sigs = [s for s in sigs for _ in range(n_samples)]
    rep_cases = [c for c in cases_l for _ in range(n_samples)]
    sample_bds = []
    for start in range(0, len(sample_texts), 64):
        end = start + 64
        engine.score_batch(
            completions=sample_texts[start:end],
            problem_id=rep_pids[start:end],
            mode=rep_modes[start:end],
            sig_json=rep_sigs[start:end],
            cases_json=rep_cases[start:end],
        )
        sample_bds.extend(engine.last_breakdowns)

    per_item: list[dict[str, Any]] = []
    for idx, row in enumerate(rows):
        gb = greedy_bds[idx]
        sbs = sample_bds[idx * n_samples : (idx + 1) * n_samples]
        s_pass_cnt = sum(1 for b in sbs if b.full_passed)
        per_item.append(
            {
                "item_id": str(row["item_id"]),
                "problem_id": str(row["problem_id"]),
                "task_type": str(row.get("task_type", "")),
                "source": str(row.get("source", "")),
                "greedy_passed": gb.full_passed,
                "greedy_compiled": gb.compiled,
                "greedy_fmt_ok": gb.fmt_ok,
                "greedy_is_cheat": gb.is_cheat,
                "greedy_cheat_reason": gb.cheat_reason,
                "greedy_error_kind": gb.error_kind,
                "greedy_passed_cases": gb.passed_cases,
                "greedy_total_cases": gb.total_cases,
                "greedy_think_chars": gb.think_chars,
                "greedy_completion_chars": gb.completion_chars,
                "greedy_completion": greedy_texts[idx],
                "sample_pass_count": s_pass_cnt,
                "sample_pass_at_k": s_pass_cnt > 0,
                "sample_cheat_count": sum(1 for b in sbs if b.is_cheat),
            }
        )

    n = len(per_item)
    g_pass = sum(1 for x in per_item if x["greedy_passed"])
    g_comp = sum(1 for x in per_item if x["greedy_compiled"])
    g_fmt = sum(1 for x in per_item if x["greedy_fmt_ok"])
    s_p1 = sum(x["sample_pass_count"] / float(n_samples) for x in per_item)
    s_pk = sum(1 for x in per_item if x["sample_pass_at_k"])
    cheats_total = sum((1 if x["greedy_is_cheat"] else 0) + x["sample_cheat_count"] for x in per_item)

    by_task: dict[str, dict[str, Any]] = {}
    for tt in sorted({x["task_type"] for x in per_item}):
        sub = [x for x in per_item if x["task_type"] == tt]
        sn = len(sub)
        by_task[tt] = {
            "total": sn,
            "greedy_passed": sum(1 for x in sub if x["greedy_passed"]),
            "pass_at_1_greedy": round(sum(1 for x in sub if x["greedy_passed"]) / sn, 4),
            "pass_at_1_sample": round(sum(x["sample_pass_count"] / float(n_samples) for x in sub) / sn, 4),
            f"pass_at_{n_samples}": round(sum(1 for x in sub if x["sample_pass_at_k"]) / sn, 4),
            "compile_rate": round(sum(1 for x in sub if x["greedy_compiled"]) / sn, 4),
        }

    metrics = {
        "model_alias": model_alias,
        "model_id": model_id,
        "total": n,
        "greedy_passed": g_pass,
        "pass_at_1_greedy": round(g_pass / n, 4),
        "pass_at_1_sample": round(s_p1 / n, 4),
        f"pass_at_{n_samples}": round(s_pk / n, 4),
        "compile_rate": round(g_comp / n, 4),
        "format_ok_rate": round(g_fmt / n, 4),
        "anti_cheat_triggers": cheats_total,
        "mean_think_chars": round(sum(x["greedy_think_chars"] for x in per_item) / n, 1),
        "mean_completion_chars": round(sum(x["greedy_completion_chars"] for x in per_item) / n, 1),
        "by_task_type": by_task,
        "elapsed_seconds": round(time.monotonic() - t0, 2),
    }
    return {"metrics": metrics, "items": per_item}


def compute_paired_flips(
    base_items: list[dict[str, Any]],
    sparse_items: list[dict[str, Any]],
    shaped_items: list[dict[str, Any]],
) -> dict[str, Any]:
    s_map = {x["item_id"]: x for x in sparse_items}
    d_map = {x["item_id"]: x for x in shaped_items}

    vs_base_shaped = {"both_pass": 0, "shaped_only": 0, "base_only": 0, "both_fail": 0}
    vs_sparse_shaped = {"both_pass": 0, "shaped_only": 0, "sparse_only": 0, "both_fail": 0}
    shaped_wins: list[dict[str, Any]] = []
    shaped_regressions: list[dict[str, Any]] = []

    for b in base_items:
        iid = b["item_id"]
        s = s_map[iid]
        d = d_map[iid]
        bp, sp, dp = bool(b["greedy_passed"]), bool(s["greedy_passed"]), bool(d["greedy_passed"])

        if bp and dp:
            vs_base_shaped["both_pass"] += 1
        elif not bp and dp:
            vs_base_shaped["shaped_only"] += 1
        elif bp and not dp:
            vs_base_shaped["base_only"] += 1
        else:
            vs_base_shaped["both_fail"] += 1

        if sp and dp:
            vs_sparse_shaped["both_pass"] += 1
        elif not sp and dp:
            vs_sparse_shaped["shaped_only"] += 1
            shaped_wins.append(
                {
                    "item_id": iid,
                    "problem_id": d["problem_id"],
                    "task_type": d["task_type"],
                    "base_err": b["greedy_error_kind"],
                    "sparse_err": s["greedy_error_kind"],
                    "sparse_cases": f"{s['greedy_passed_cases']}/{s['greedy_total_cases']}",
                    "shaped_cases": f"{d['greedy_passed_cases']}/{d['greedy_total_cases']}",
                }
            )
        elif sp and not dp:
            vs_sparse_shaped["sparse_only"] += 1
            shaped_regressions.append(
                {
                    "item_id": iid,
                    "problem_id": d["problem_id"],
                    "task_type": d["task_type"],
                    "shaped_err": d["greedy_error_kind"],
                    "shaped_cases": f"{d['greedy_passed_cases']}/{d['greedy_total_cases']}",
                }
            )
        else:
            vs_sparse_shaped["both_fail"] += 1

    return {
        "shaped_vs_base_greedy": vs_base_shaped,
        "shaped_vs_sparse_greedy": vs_sparse_shaped,
        "shaped_only_wins_vs_sparse": shaped_wins[:10],
        "shaped_regressions_vs_sparse": shaped_regressions[:10],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate Base vs GRPO Sparse vs GRPO Shaped via vLLM :18000")
    parser.add_argument("--base-model", type=str, default="Qwen/Qwen2.5-Coder-3B-Instruct")
    parser.add_argument("--arm1-lora", type=Path, default=DEFAULT_RUN_ROOT / "arm1-sparse" / "lora_adapter")
    parser.add_argument("--arm2-lora", type=Path, default=DEFAULT_RUN_ROOT / "arm2-shaped" / "lora_adapter")
    parser.add_argument("--val-parquet", type=Path, default=DEFAULT_RUN_ROOT / "datasets" / "val_holdout.parquet")
    parser.add_argument("--lcb-parquet", type=Path, default=DEFAULT_RUN_ROOT / "datasets" / "lcb_holdout.parquet")
    parser.add_argument("--verifier-url", type=str, default="http://127.0.0.1:18090/v1/batch-verify")
    parser.add_argument("--eval-dir", type=Path, default=DEFAULT_RUN_ROOT / "eval")
    parser.add_argument("--report-path", type=Path, default=DEFAULT_REPORT_PATH)
    parser.add_argument("--max-tokens", type=int, default=1024)
    parser.add_argument("--n-samples", type=int, default=4)
    parser.add_argument("--host", type=str, default="127.0.0.1")
    parser.add_argument("--port", type=int, default=18000)
    args = parser.parse_args()

    assert args.arm1_lora.exists(), f"Missing arm1 lora: {args.arm1_lora}"
    assert args.arm2_lora.exists(), f"Missing arm2 lora: {args.arm2_lora}"
    assert not is_port_open(args.host, args.port), f"Port {args.port} already open"

    args.eval_dir.mkdir(parents=True, exist_ok=True)
    args.report_path.parent.mkdir(parents=True, exist_ok=True)
    server_log = args.eval_dir / "vllm_eval_server.log"

    vram_before_mb = query_nvidia_used_mb()
    t0 = time.monotonic()

    cmd = [
        VLLM_BIN,
        "serve",
        args.base_model,
        "--served-model-name",
        args.base_model,
        "--host",
        args.host,
        "--port",
        str(args.port),
        "--dtype",
        "bfloat16",
        "--max-model-len",
        "3072",
        "--gpu-memory-utilization",
        "0.68",
        "--max-num-seqs",
        "8",
        "--enforce-eager",
        "--enable-lora",
        "--max-loras",
        "2",
        "--max-lora-rank",
        "16",
        "--lora-modules",
        f"grpo-sparse={args.arm1_lora}",
        f"grpo-shaped={args.arm2_lora}",
    ]

    env = os.environ.copy()
    env["PYTHONUNBUFFERED"] = "1"
    log_fp = server_log.open("w", encoding="utf-8")
    proc = subprocess.Popen(
        cmd,
        stdout=log_fp,
        stderr=subprocess.STDOUT,
        start_new_session=True,
        env=env,
    )

    val_rows = load_table_rows(args.val_parquet)
    lcb_rows = load_table_rows(args.lcb_parquet)
    engine = CodingDanceRewardEngine(
        reward_mode="shaped",
        verifier_url=args.verifier_url,
        timeout_ms=2000,
        total_ms=6000,
        memory_mb=512,
        num_generations=1,
    )

    try:
        deadline = time.monotonic() + 600.0
        ready = False
        expected_models = {args.base_model, "grpo-sparse", "grpo-shaped"}
        with httpx.Client(timeout=5.0) as http:
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    raise RuntimeError(f"vLLM exited early with {proc.returncode}; check {server_log}")
                try:
                    h = http.get(f"http://{args.host}:{args.port}/health")
                    if h.status_code == 200:
                        m = http.get(f"http://{args.host}:{args.port}/v1/models")
                        if m.status_code == 200:
                            served = {x["id"] for x in m.json().get("data", [])}
                            if expected_models.issubset(served):
                                ready = True
                                print(f"[eval] vLLM ready in {time.monotonic()-t0:.1f}s: {sorted(served)}", flush=True)
                                break
                except Exception:
                    pass
                time.sleep(1.5)
        if not ready:
            raise TimeoutError(f"vLLM did not become ready within 600s; check {server_log}")

        vram_serving_mb = query_nvidia_used_mb()
        client = OpenAI(base_url=f"http://{args.host}:{args.port}/v1", api_key="EMPTY")

        models = [
            ("base", args.base_model),
            ("grpo_sparse", "grpo-sparse"),
            ("grpo_shaped", "grpo-shaped"),
        ]

        details: dict[str, Any] = {"coding_dance_holdout": {}, "livecodebench_v6": {}}
        summary_tables: dict[str, Any] = {"coding_dance_holdout": {}, "livecodebench_v6": {}}

        for ds_name, ds_rows in (("coding_dance_holdout", val_rows), ("livecodebench_v6", lcb_rows)):
            for alias, mid in models:
                print(f"[eval] Evaluating {alias} on {ds_name} ({len(ds_rows)} problems)...", flush=True)
                res = evaluate_dataset_model(
                    client=client,
                    engine=engine,
                    model_alias=alias,
                    model_id=mid,
                    rows=ds_rows,
                    max_tokens=args.max_tokens,
                    n_samples=args.n_samples,
                    concurrency=4,
                )
                details[ds_name][alias] = res
                summary_tables[ds_name][alias] = res["metrics"]
                print(f"[eval] {ds_name} {alias}: {json.dumps(res['metrics'])}", flush=True)

        paired = {
            "coding_dance_holdout": compute_paired_flips(
                details["coding_dance_holdout"]["base"]["items"],
                details["coding_dance_holdout"]["grpo_sparse"]["items"],
                details["coding_dance_holdout"]["grpo_shaped"]["items"],
            ),
            "livecodebench_v6": compute_paired_flips(
                details["livecodebench_v6"]["base"]["items"],
                details["livecodebench_v6"]["grpo_sparse"]["items"],
                details["livecodebench_v6"]["grpo_shaped"]["items"],
            ),
        }
    finally:
        engine.close()
        terminate_process_group(proc)
        log_fp.close()

    vram_release_limit = max(4500, vram_before_mb + 350)
    release_deadline = time.monotonic() + 25.0
    vram_after_mb = query_nvidia_used_mb()
    while time.monotonic() < release_deadline:
        if vram_after_mb <= vram_release_limit and not is_port_open(args.host, args.port):
            break
        time.sleep(1.0)
        vram_after_mb = query_nvidia_used_mb()

    (args.eval_dir / "eval_details.json").write_text(
        json.dumps({"summary": summary_tables, "paired": paired, "details": details}, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    report = {
        "base_model": args.base_model,
        "vram_before_mb": vram_before_mb,
        "vram_serving_mb": vram_serving_mb,
        "vram_after_mb": vram_after_mb,
        "port_closed_after_exit": not is_port_open(args.host, args.port),
        "total_elapsed_seconds": round(time.monotonic() - t0, 2),
        "results": summary_tables,
        "paired_flips": paired,
    }
    args.report_path.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2, ensure_ascii=False), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
