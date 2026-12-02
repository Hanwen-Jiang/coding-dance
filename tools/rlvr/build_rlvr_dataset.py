#!/usr/bin/env python3
"""Build 70/30 anti-contamination split manifest and verified RLVR datasets.

Outputs:
  - tools/rlvr/split_manifest.json (frozen 70/30 split with SHA-256 fingerprints)
  - tools/rlvr/dataset_stats.json (lightweight dataset summary)
  - /home/hanwen/ml-lab/runs/track2-coding-dance/datasets/
      - train.parquet
      - val_holdout.parquet
      - lcb_holdout.parquet
"""

from __future__ import annotations

import argparse
import ast
import base64
import copy
import hashlib
import html
import json
import os
import pickle
import random
import re
import zlib
from collections import defaultdict
from pathlib import Path
from typing import Any

import httpx
import pyarrow as pa
import pyarrow.parquet as pq
from huggingface_hub import hf_hub_download

REPO_ROOT = Path(__file__).resolve().parents[2]
RLVR_DIR = Path(__file__).resolve().parent
DATA_DIR = REPO_ROOT / "tools" / "illustrations" / "data"
CASES_DIR = REPO_ROOT / "tools" / "illustrations" / "cases"
PRACTICE_DIR = REPO_ROOT / "tools" / "practice" / "data"
PROBLEMS_DIR = REPO_ROOT / "problems"

DEFAULT_OUT_DIR = Path("/home/hanwen/ml-lab/runs/track2-coding-dance/datasets")
DEFAULT_VERIFIER_URL = "http://127.0.0.1:18090/v1/batch-verify"

# Equivalence clusters prevent semantically identical Hot 100 and Topic problems
# from straddling train and holdout splits.
EQUIVALENCE_CLUSTERS: dict[str, list[str]] = {
    "eq:subsets": ["0078", "topic:backtracking.subsets"],
    "eq:permute": ["0046", "topic:backtracking.permute"],
    "eq:inorder": ["0094", "topic:binary-tree.inorder-iter"],
    "eq:buildTree": ["0105", "topic:binary-tree.build"],
    "eq:kthLargest": ["0215", "topic:quick-sort.select"],
    "eq:trie": ["0208", "topic:trie.basic"],
    "eq:twoSum": ["0001", "topic:two-pointers.opposite"],
    "eq:slidingWindowExtremum": ["0239", "topic:monotonic.queue"],
    "eq:courseSchedule": ["0207", "topic:topo-sort.kahn"],
    "eq:sortArray": ["topic:heap-sort.sort", "topic:merge-sort.sort", "topic:quick-sort.sort"],
}

SYSTEM_PROMPT = (
    "You are an expert competitive programmer and Python engineer.\n"
    "First, analyze the algorithm, time/space complexity, and boundary edge cases inside `<think>...</think>`.\n"
    "Then output a single runnable ```python ... ``` code block preserving the exact starter class and method signature."
)

HTML_TAG_RE = re.compile(r"<[^>]+>")
MULTI_NL_RE = re.compile(r"\n{3,}")
TOKEN_RE = re.compile(r"[a-zA-Z0-9_]+")


def sha256_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def sha256_json(obj: Any) -> str:
    raw = json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return sha256_bytes(raw)


def clean_html_text(raw: str) -> str:
    if not raw:
        return ""
    s = raw.replace("<br>", "\n").replace("<br/>", "\n").replace("<br />", "\n")
    s = s.replace("</p>", "\n").replace("</li>", "\n").replace("</pre>", "\n")
    s = s.replace("<li>", "- ")
    s = HTML_TAG_RE.sub("", s)
    s = html.unescape(s).replace("\xa0", " ")
    s = MULTI_NL_RE.sub("\n\n", s)
    return s.strip()


def tokenize_for_dedup(text: str) -> set[str]:
    return {t.lower() for t in TOKEN_RE.findall(text) if len(t) >= 2}


def jaccard(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def _strip_problem_md(md_text: str) -> str:
    # Keep only title, metadata table, and problem description (drop 图解 links)
    lines = md_text.splitlines()
    kept: list[str] = []
    for line in lines:
        if line.strip().startswith("## 思路图解"):
            break
        kept.append(line)
    return clean_html_text("\n".join(kept))


def _synthesize_python_starter(sig: dict[str, Any]) -> str:
    if sig.get("cls"):
        cls = sig["cls"]
        ctor = sig.get("ctor") or []
        ctor_args = ", ".join(f"arg{i}" for i in range(len(ctor)))
        lines = [f"class {cls}:", f"    def __init__(self{', ' + ctor_args if ctor_args else ''}):", "        pass", ""]
        for mname, (ps, _ret) in (sig.get("methods") or {}).items():
            m_args = ", ".join(f"arg{i}" for i in range(len(ps)))
            lines.append(f"    def {mname}(self{', ' + m_args if m_args else ''}):")
            lines.append("        pass")
            lines.append("")
        return "\n".join(lines).strip()
    fn = sig.get("fn", "solve")
    ps = sig.get("params") or []
    args = ", ".join(f"arg{i}" for i in range(len(ps)))
    return f"class Solution:\n    def {fn}(self{', ' + args if args else ''}):\n        pass"


def load_all_units() -> list[dict[str, Any]]:
    unit_to_eq: dict[str, str] = {}
    for eq_name, members in EQUIVALENCE_CLUSTERS.items():
        for m in members:
            unit_to_eq[m] = eq_name

    units: list[dict[str, Any]] = []

    # 1. Load 100 Hot problems
    md_by_id: dict[str, Path] = {}
    for p in sorted(PROBLEMS_DIR.glob("*.md")):
        prefix = p.name.split(".", 1)[0]
        if prefix.isdigit():
            md_by_id[f"{int(prefix):04d}"] = p

    for case_file in sorted(CASES_DIR.glob("*.json")):
        uid = case_file.stem
        data_file = DATA_DIR / f"{uid}.json"
        prac_file = PRACTICE_DIR / f"{uid}.json"
        if not data_file.exists() or not prac_file.exists():
            continue
        case_raw = case_file.read_bytes()
        case_obj = json.loads(case_raw)
        data_obj = json.loads(data_file.read_text(encoding="utf-8"))
        prac_obj = json.loads(prac_file.read_text(encoding="utf-8"))

        ref_code = ""
        for c in data_obj.get("codes", []):
            if c.get("code"):
                ref_code = c["code"]
                break

        md_text = _strip_problem_md(md_by_id[uid].read_text(encoding="utf-8")) if uid in md_by_id else ""
        starter = prac_obj.get("starters", {}).get("leetcode", {}).get("python", "").strip()
        if not starter:
            starter = _synthesize_python_starter(case_obj["sig"])

        units.append(
            {
                "unit_id": uid,
                "kind": "hot",
                "name": str(data_obj.get("name", "")),
                "level": str(data_obj.get("level", "中等")),
                "topic": str(data_obj.get("topic", "综合")),
                "equivalence_group": unit_to_eq.get(uid, f"solo:{uid}"),
                "sig": case_obj["sig"],
                "cases_file": str(case_file.relative_to(REPO_ROOT)),
                "cases_sha256": sha256_bytes(case_raw),
                "total_cases": len(case_obj.get("cases", [])),
                "fixed_cases": int(case_obj.get("fixed", 0)),
                "statement": md_text,
                "starter": starter,
                "ref_code": ref_code,
                "examples": prac_obj.get("examples", []),
            }
        )

    # 2. Load 52 Topic sections
    for t_file in sorted((DATA_DIR / "topics").glob("*.json")):
        if t_file.name == "index.json":
            continue
        t_obj = json.loads(t_file.read_text(encoding="utf-8"))
        slug = t_obj["slug"]
        for sec in t_obj.get("sections", []):
            key = sec["key"]
            c_file = CASES_DIR / "topics" / f"{slug}.{key}.json"
            if not c_file.exists():
                continue
            uid = f"topic:{slug}.{key}"
            case_raw = c_file.read_bytes()
            case_obj = json.loads(case_raw)
            ref_code = ""
            for c in sec.get("codes", []):
                if c.get("code"):
                    ref_code = c["code"]
                    break
            body_text = "\n\n".join(clean_html_text(p) for p in sec.get("body", []))
            points_text = "\n".join(
                f"- {pt.get('t', '')}: {clean_html_text(pt.get('body', ''))}" for pt in sec.get("points", [])
            )
            stmt = f"# {t_obj.get('name', slug)} · {sec.get('t', key)}\n\n{body_text}"
            if points_text:
                stmt += f"\n\nKey notes:\n{points_text}"

            # Extract starter from ref_code signature
            starter = _extract_starter_from_code(ref_code, case_obj["sig"])
            ex_cases = case_obj.get("cases", [])[: min(2, int(case_obj.get("fixed", 2)))]
            units.append(
                {
                    "unit_id": uid,
                    "kind": f"topic_{t_obj.get('kind', 'algo')}",
                    "name": f"{t_obj.get('name', slug)}·{sec.get('t', key)}",
                    "level": "基础",
                    "topic": str(t_obj.get("name", slug)),
                    "equivalence_group": unit_to_eq.get(uid, f"solo:{uid}"),
                    "sig": case_obj["sig"],
                    "cases_file": str(c_file.relative_to(REPO_ROOT)),
                    "cases_sha256": sha256_bytes(case_raw),
                    "total_cases": len(case_obj.get("cases", [])),
                    "fixed_cases": int(case_obj.get("fixed", 0)),
                    "statement": stmt,
                    "starter": starter,
                    "ref_code": ref_code,
                    "examples": [{"input": c["in"], "expected": c["out"]} for c in ex_cases],
                }
            )

    return units


def _extract_starter_from_code(ref_code: str, sig: dict[str, Any]) -> str:
    try:
        tree = ast.parse(ref_code)
        lines = ref_code.splitlines()
        out: list[str] = []
        for node in tree.body:
            if isinstance(node, ast.ClassDef):
                out.append(f"class {node.name}:")
                for sub in node.body:
                    if isinstance(sub, ast.FunctionDef):
                        # Keep def header line verbatim from ref_code
                        hdr = lines[sub.lineno - 1]
                        out.append(hdr.split("#")[0].rstrip())
                        out.append("        pass")
                        out.append("")
        if out:
            return "\n".join(out).strip()
    except Exception:
        pass
    return _synthesize_python_starter(sig)


def build_or_verify_split_manifest(units: list[dict[str, Any]], seed: int = 42, force: bool = False) -> dict[str, Any]:
    manifest_path = RLVR_DIR / "split_manifest.json"
    if manifest_path.exists() and not force:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        # Verify integrity
        expected_hash = manifest.get("manifest_sha256", "")
        check_obj = {k: v for k, v in manifest.items() if k != "manifest_sha256"}
        assert sha256_json(check_obj) == expected_hash, "split_manifest.json checksum mismatch!"
        return manifest

    rng = random.Random(seed)
    hot_units = [u for u in units if u["kind"] == "hot"]
    topic_units = [u for u in units if u["kind"] != "hot"]
    assert len(hot_units) == 100, f"Expected 100 hot units, got {len(hot_units)}"
    assert len(topic_units) == 52, f"Expected 52 topic units, got {len(topic_units)}"

    # Stratified 70/30 split of Hot 100 by level (20 easy -> 14/6, 68 med -> 48/20, 12 hard -> 8/4)
    # Within each level, group by topic for balanced topic coverage.
    by_level: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for u in hot_units:
        by_level[u["level"]].append(u)

    hot_targets = {"简单": 6, "中等": 20, "困难": 4}
    holdout_ids: set[str] = set()
    for lvl, items in sorted(by_level.items()):
        by_topic: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for it in items:
            by_topic[it["topic"]].append(it)
        ordered: list[dict[str, Any]] = []
        topics_sorted = sorted(by_topic.keys())
        rng.shuffle(topics_sorted)
        for tp in topics_sorted:
            bucket = sorted(by_topic[tp], key=lambda x: x["unit_id"])
            rng.shuffle(bucket)
            ordered.extend(bucket)
        # Pick evenly spaced indices after topic-shuffled ordering for stratified holdout
        k_hold = hot_targets[lvl]
        step = len(ordered) / float(k_hold)
        chosen_idx = {int((i + 0.5) * step) for i in range(k_hold)}
        while len(chosen_idx) < k_hold:
            chosen_idx.add(rng.randrange(len(ordered)))
        for idx in chosen_idx:
            holdout_ids.add(ordered[idx]["unit_id"])

    assert len(holdout_ids) == 30, f"Expected 30 hot holdout, got {len(holdout_ids)}"

    # Propagate equivalence groups to Topic sections
    eq_to_split: dict[str, str] = {}
    for u in hot_units:
        sp = "holdout" if u["unit_id"] in holdout_ids else "train"
        eq_to_split[u["equivalence_group"]] = sp

    forced_topic_hold = 0
    unlinked_topics: list[dict[str, Any]] = []
    for u in topic_units:
        eq = u["equivalence_group"]
        if eq in eq_to_split:
            if eq_to_split[eq] == "holdout":
                holdout_ids.add(u["unit_id"])
                forced_topic_hold += 1
        else:
            unlinked_topics.append(u)

    # Target 16 total topic holdout out of 52 (30.77%)
    need_topic_hold = 16 - forced_topic_hold
    # Group remaining unlinked topics by equivalence_group (e.g. eq:sortArray has 3)
    eq_clusters: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for u in unlinked_topics:
        eq_clusters[u["equivalence_group"]].append(u)

    solo_clusters = [c for c in eq_clusters.values() if len(c) == 1]
    multi_clusters = [c for c in eq_clusters.values() if len(c) > 1]
    # Keep multi-cluster (sortArray: 3 sections) in train, sample need_topic_hold from solo clusters stratified by kind
    by_kind: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for c in solo_clusters:
        by_kind[c[0]["kind"]].append(c[0])
    for k in by_kind:
        by_kind[k].sort(key=lambda x: x["unit_id"])
        rng.shuffle(by_kind[k])

    ds_pool = by_kind.get("topic_ds", [])
    algo_pool = by_kind.get("topic_algo", [])
    ds_take = round(need_topic_hold * len(ds_pool) / max(1, len(ds_pool) + len(algo_pool)))
    algo_take = need_topic_hold - ds_take
    for u in ds_pool[:ds_take] + algo_pool[:algo_take]:
        holdout_ids.add(u["unit_id"])

    # Verify equivalence cluster invariant: no eq group straddles train and holdout
    eq_splits: dict[str, set[str]] = defaultdict(set)
    manifest_units: list[dict[str, Any]] = []
    for u in sorted(units, key=lambda x: x["unit_id"]):
        sp = "holdout" if u["unit_id"] in holdout_ids else "train"
        eq_splits[u["equivalence_group"]].add(sp)
        manifest_units.append(
            {
                "unit_id": u["unit_id"],
                "kind": u["kind"],
                "name": u["name"],
                "level": u["level"],
                "topic": u["topic"],
                "split": sp,
                "equivalence_group": u["equivalence_group"],
                "sig": u["sig"],
                "cases_file": u["cases_file"],
                "cases_sha256": u["cases_sha256"],
                "total_cases": u["total_cases"],
                "fixed_cases": u["fixed_cases"],
            }
        )

    for eq, sps in eq_splits.items():
        assert len(sps) == 1, f"Equivalence group {eq} straddles train/holdout: {sps}"

    train_ids = sorted(m["unit_id"] for m in manifest_units if m["split"] == "train")
    hold_ids = sorted(m["unit_id"] for m in manifest_units if m["split"] == "holdout")

    manifest_body = {
        "version": 1,
        "seed": seed,
        "counts": {
            "total": len(manifest_units),
            "train": len(train_ids),
            "holdout": len(hold_ids),
            "hot_train": sum(1 for m in manifest_units if m["kind"] == "hot" and m["split"] == "train"),
            "hot_holdout": sum(1 for m in manifest_units if m["kind"] == "hot" and m["split"] == "holdout"),
            "topic_train": sum(1 for m in manifest_units if m["kind"] != "hot" and m["split"] == "train"),
            "topic_holdout": sum(1 for m in manifest_units if m["kind"] != "hot" and m["split"] == "holdout"),
        },
        "equivalence_clusters": EQUIVALENCE_CLUSTERS,
        "train_ids": train_ids,
        "holdout_ids": hold_ids,
        "train_ids_sha256": sha256_json(train_ids),
        "holdout_ids_sha256": sha256_json(hold_ids),
        "units": manifest_units,
    }
    manifest = {**manifest_body, "manifest_sha256": sha256_json(manifest_body)}
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return manifest


def make_prompt_messages(user_content: str) -> list[dict[str, str]]:
    return [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": user_content},
    ]


def format_task_a_prompt(unit: dict[str, Any], variant: int = 0) -> str:
    examples_str = ""
    if unit.get("examples"):
        ex_lines = []
        for idx, ex in enumerate(unit["examples"][:2], start=1):
            ex_lines.append(f"Example {idx}: input={json.dumps(ex['input'], ensure_ascii=False)} -> output={json.dumps(ex['expected'], ensure_ascii=False)}")
        examples_str = "\n".join(ex_lines)

    if variant == 0:
        return (
            f"Problem [{unit['unit_id']}]: {unit['name']} (Difficulty: {unit['level']}, Topic: {unit['topic']})\n\n"
            f"{unit['statement']}\n\n"
            + (f"{examples_str}\n\n" if examples_str else "")
            + f"Implement the Python solution using this exact starter:\n```python\n{unit['starter']}\n```"
        )
    return (
        f"Solve problem {unit['name']} ({unit['topic']}).\n"
        f"Requirements & constraints:\n{unit['statement'][:1200]}\n\n"
        + (f"Sample checks:\n{examples_str}\n\n" if examples_str else "")
        + f"Starter signature:\n```python\n{unit['starter']}\n```"
    )


def format_task_b_prompt(unit: dict[str, Any], buggy_code: str, fail_summary: str) -> str:
    return (
        f"Debug & Fix Task [{unit['unit_id']}]: {unit['name']}\n"
        f"A student submitted the following Python solution, which fails on the test harness.\n\n"
        f"Problem statement:\n{unit['statement'][:1100]}\n\n"
        f"Student's buggy code:\n```python\n{buggy_code}\n```\n\n"
        f"Observed failure from judge:\n{fail_summary}\n\n"
        f"Diagnose the root cause inside `<think>...</think>` and provide the fixed complete Python code inside ```python ... ```."
    )


def _generate_buggy_mutants(ref_code: str) -> list[tuple[str, str]]:
    """Apply small, realistic algorithmic bug mutations to a reference Python solution."""
    mutants: list[tuple[str, str]] = []
    seen_codes: set[str] = {ref_code.strip()}

    try:
        tree = ast.parse(ref_code)
    except SyntaxError:
        return mutants

    # Strategy 1: AST comparison / binary op / constant mutations
    class _OpMutator(ast.NodeTransformer):
        def __init__(self, target_idx: int, mode: str) -> None:
            self.target_idx = target_idx
            self.mode = mode
            self.cur = 0
            self.applied = False

        def visit_Compare(self, node: ast.Compare) -> ast.AST:
            self.generic_visit(node)
            if self.mode == "cmp" and len(node.ops) == 1:
                op_map = {
                    ast.LtE: ast.Lt,
                    ast.Lt: ast.LtE,
                    ast.GtE: ast.Gt,
                    ast.Gt: ast.GtE,
                    ast.Eq: ast.NotEq,
                }
                t = type(node.ops[0])
                if t in op_map:
                    if self.cur == self.target_idx:
                        node.ops[0] = op_map[t]()
                        self.applied = True
                    self.cur += 1
            return node

        def visit_BinOp(self, node: ast.BinOp) -> ast.AST:
            self.generic_visit(node)
            if self.mode == "binop" and isinstance(node.op, (ast.Add, ast.Sub)):
                if isinstance(node.right, ast.Constant) and node.right.value == 1:
                    if self.cur == self.target_idx:
                        node.op = ast.Sub() if isinstance(node.op, ast.Add) else ast.Add()
                        self.applied = True
                    self.cur += 1
            return node

        def visit_Constant(self, node: ast.Constant) -> ast.AST:
            if self.mode == "const" and isinstance(node.value, int) and not isinstance(node.value, bool):
                if node.value in (0, 1, -1):
                    if self.cur == self.target_idx:
                        node.value = 1 if node.value == 0 else 0
                        self.applied = True
                    self.cur += 1
            return node

    for mode_name in ("cmp", "binop", "const"):
        for idx in range(6):
            cloned = copy.deepcopy(tree)
            mut = _OpMutator(idx, mode_name)
            new_tree = mut.visit(cloned)
            if not mut.applied:
                break
            ast.fix_missing_locations(new_tree)
            try:
                code = ast.unparse(new_tree)
            except Exception:
                continue
            if code.strip() not in seen_codes:
                seen_codes.add(code.strip())
                mutants.append((f"{mode_name}#{idx}", code))

    # Strategy 2: Drop a boundary `if ...: return ...` guard
    lines = ref_code.splitlines()
    for i, line in enumerate(lines):
        stripped = line.strip()
        if stripped.startswith("if ") and stripped.endswith(":") and i + 1 < len(lines):
            nxt = lines[i + 1].strip()
            if nxt.startswith("return "):
                indent = len(line) - len(line.lstrip())
                nxt_indent = len(lines[i + 1]) - len(lines[i + 1].lstrip())
                if nxt_indent > indent:
                    cand = "\n".join(lines[:i] + lines[i + 2 :])
                    try:
                        ast.parse(cand)
                        if cand.strip() not in seen_codes:
                            seen_codes.add(cand.strip())
                            mutants.append((f"drop_guard@{i+1}", cand))
                    except SyntaxError:
                        pass

    return mutants


def verify_and_select_mutants(
    units: list[dict[str, Any]],
    verifier_url: str,
    max_per_unit: int,
    client: httpx.Client,
) -> dict[str, list[tuple[str, str, str]]]:
    """Generate and verify buggy mutants via :18090, returning {unit_id: [(tag, code, fail_summary)]}."""
    candidates: list[tuple[str, str, str]] = []
    unit_map = {u["unit_id"]: u for u in units}
    for u in units:
        if not u["ref_code"]:
            continue
        for tag, mcode in _generate_buggy_mutants(u["ref_code"]):
            candidates.append((u["unit_id"], tag, mcode))

    selected: dict[str, list[tuple[str, str, str]]] = defaultdict(list)
    batch_size = 64
    for start in range(0, len(candidates), batch_size):
        chunk = candidates[start : start + batch_size]
        items = [
            {
                "item_id": f"{uid}::{tag}",
                "problem_id": uid,
                "lang": "python",
                "mode": "leetcode",
                "code": mcode,
            }
            for uid, tag, mcode in chunk
        ]
        resp = client.post(
            verifier_url,
            json={"timeout_ms": 1500, "total_ms": 4000, "memory_mb": 512, "items": items},
        )
        resp.raise_for_status()
        results = resp.json().get("results", [])
        for (uid, tag, mcode), vr in zip(chunk, results, strict=True):
            if len(selected[uid]) >= max_per_unit:
                continue
            if not vr.get("compiled"):
                continue
            passed = int(vr.get("passed_cases", 0))
            total = int(vr.get("total_cases", 0))
            if total == 0 or passed >= total:
                continue
            u = unit_map[uid]
            ex = u["examples"][0] if u.get("examples") else None
            ex_hint = f"Sample input: {json.dumps(ex['input'], ensure_ascii=False)}, expected: {json.dumps(ex['expected'], ensure_ascii=False)}" if ex else ""
            fail_summary = (
                f"error_kind={vr.get('error_kind')}, passed={passed}/{total}. "
                f"detail={vr.get('error_detail', 'wrong answer')}. {ex_hint}"
            ).strip()
            selected[uid].append((tag, mcode, fail_summary))

    return selected


def _infer_sig_type(val: Any) -> str | None:
    if isinstance(val, bool):
        return "bool"
    if isinstance(val, int):
        return "int"
    if isinstance(val, float):
        return "double"
    if isinstance(val, str):
        return "string"
    if isinstance(val, list):
        if len(val) == 0:
            return "int[]"
        elem_types = {_infer_sig_type(x) for x in val}
        if None in elem_types or len(elem_types) != 1:
            return None
        inner = next(iter(elem_types))
        if inner.endswith("[][]"):
            return None
        return f"{inner}[]"
    return None


def _is_json_primitive_or_nested_list(val: Any) -> bool:
    if val is None or isinstance(val, (bool, int, float, str)):
        return True
    if isinstance(val, list):
        return all(_is_json_primitive_or_nested_list(x) for x in val)
    return False


def _convert_single_func_to_leetcode(
    fn_name: str,
    param_names: list[str],
    ref_code: str,
    test_cases: list[tuple[list[Any], Any]],
) -> tuple[str, dict[str, Any], list[dict[str, Any]], str] | None:
    if not test_cases or not param_names:
        return None
    # Infer consistent param & return types from test cases
    param_types: list[str] = []
    for p_idx in range(len(param_names)):
        inferred = None
        for args, _exp in test_cases:
            if len(args) != len(param_names):
                return None
            t = _infer_sig_type(args[p_idx])
            if t is None:
                return None
            if inferred is None:
                inferred = t
            elif inferred != t:
                if {inferred, t} == {"int", "double"}:
                    inferred = "double"
                elif {inferred, t} == {"int[]", "double[]"}:
                    inferred = "double[]"
                else:
                    return None
        if not inferred:
            return None
        param_types.append(inferred)

    ret_type = None
    for _args, exp in test_cases:
        t = _infer_sig_type(exp)
        if t is None:
            return None
        if ret_type is None:
            ret_type = t
        elif ret_type != t:
            if {ret_type, t} == {"int", "double"}:
                ret_type = "double"
            else:
                return None
    if not ret_type:
        return None

    sig = {"fn": fn_name, "params": param_types, "ret": ret_type}
    cases = [{"input": args, "expected": exp, "quick": i < 2} for i, (args, exp) in enumerate(test_cases[:10])]

    # Wrap reference solution into class Solution (only if top-level fn_name exists cleanly)
    try:
        tree = ast.parse(ref_code)
    except SyntaxError:
        return None
    fn_defs = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == fn_name]
    if len(fn_defs) != 1:
        return None
    # Reject solutions that rely on helper top-level imports we forbid or multiple classes
    if any(isinstance(n, ast.ClassDef) for n in tree.body):
        return None

    lines = ref_code.splitlines()
    # Indent everything under class Solution except imports
    import_lines: list[str] = []
    body_lines: list[str] = []
    for ln in lines:
        s = ln.strip()
        if s.startswith("import ") or s.startswith("from "):
            import_lines.append(ln)
        else:
            body_lines.append(ln)

    indented_body: list[str] = []
    fn_line_pat = re.compile(rf"^(\s*)def\s+{re.escape(fn_name)}\s*\(")
    for ln in body_lines:
        m = fn_line_pat.match(ln)
        if m and len(m.group(1)) == 0:
            # Inject self as first parameter
            after_paren = ln[m.end() :]
            prefix = f"    def {fn_name}(self"
            if after_paren.lstrip().startswith(")"):
                indented_body.append(prefix + after_paren)
            else:
                indented_body.append(prefix + ", " + after_paren)
        elif ln.strip() == "":
            indented_body.append("")
        else:
            # Also rewrite recursive self-calls if any -> simple helper check: skip recursive functions
            indented_body.append("    " + ln)

    wrapped_ref = ("\n".join(import_lines) + "\n\n" if import_lines else "") + "class Solution:\n" + "\n".join(indented_body)
    # Skip if wrapped_ref calls fn_name directly without self.
    try:
        wtree = ast.parse(wrapped_ref)
        for sub in ast.walk(wtree):
            if isinstance(sub, ast.Call) and isinstance(sub.func, ast.Name) and sub.func.id == fn_name:
                return None
    except SyntaxError:
        return None

    starter = f"class Solution:\n    def {fn_name}(self, {', '.join(param_names)}):"
    return starter, sig, cases, wrapped_ref


def _parse_assert_cases(assert_sources: list[str], fn_name: str) -> list[tuple[list[Any], Any]]:
    cases: list[tuple[list[Any], Any]] = []
    for src in assert_sources:
        try:
            tree = ast.parse(src)
        except SyntaxError:
            continue
        for node in ast.walk(tree):
            if not isinstance(node, ast.Assert):
                continue
            test = node.test
            if not (isinstance(test, ast.Compare) and len(test.ops) == 1 and isinstance(test.ops[0], ast.Eq)):
                continue
            call_node, exp_node = test.left, test.comparators[0]
            if not (isinstance(call_node, ast.Call) and isinstance(call_node.func, ast.Name) and call_node.func.id == fn_name):
                continue
            if call_node.keywords:
                continue
            try:
                args = [ast.literal_eval(a) for a in call_node.args]
                exp = ast.literal_eval(exp_node)
            except Exception:
                continue
            if all(_is_json_primitive_or_nested_list(a) for a in args) and _is_json_primitive_or_nested_list(exp):
                cases.append((args, exp))
    return cases


def load_lcb_holdout(max_items: int = 40) -> list[dict[str, Any]]:
    p_lcb = hf_hub_download(
        "livecodebench/code_generation_lite",
        "test6.jsonl",
        repo_type="dataset",
        endpoint=os.environ.get("HF_ENDPOINT", "https://hf-mirror.com"),
    )
    with open(p_lcb, encoding="utf-8") as fp:
        raw_rows = [json.loads(line) for line in fp]

    # Sort newest first, pick balanced 20 easy + 20 medium stdin/simple-functional problems
    raw_rows.sort(key=lambda r: (r.get("contest_date", ""), r.get("question_id", "")), reverse=True)

    selected: list[dict[str, Any]] = []
    counts = {"easy": 0, "medium": 0}
    targets = {"easy": max_items // 2, "medium": max_items - (max_items // 2)}

    for r in raw_rows:
        diff = str(r.get("difficulty", "")).lower()
        if diff not in targets or counts[diff] >= targets[diff]:
            continue
        pub = json.loads(r["public_test_cases"])
        if not pub:
            continue
        testtype = pub[0].get("testtype", "")
        if testtype != "stdin":
            continue
        priv_raw = r["private_test_cases"]
        try:
            priv = json.loads(priv_raw)
        except Exception:
            try:
                priv = json.loads(pickle.loads(zlib.decompress(base64.b64decode(priv_raw.encode("utf-8")))))
            except Exception:
                priv = []
        all_cases = pub + priv
        # Filter to clean UTF-8 cases under 4KB each, cap at 10 cases
        clean_cases = [
            {"stdin": c["input"], "stdout": c["output"], "quick": i < len(pub)}
            for i, c in enumerate(all_cases[:10])
            if isinstance(c.get("input"), str) and isinstance(c.get("output"), str) and len(c["input"]) <= 4096 and len(c["output"]) <= 4096
        ]
        if len(clean_cases) < 3:
            continue

        user_prompt = (
            f"External Time-Split Benchmark [LiveCodeBench {r['question_id']}] ({r['contest_date'][:10]}, {diff}): "
            f"{r['question_title']}\n\n"
            f"{r['question_content']}\n\n"
            f"Write a complete standalone Python 3 program that reads from standard input (`sys.stdin`) and prints the exact required output to standard output."
        )
        selected.append(
            {
                "item_id": f"lcb:{r['question_id']}",
                "problem_id": f"lcb:{r['question_id']}",
                "source": "livecodebench_v6",
                "task_type": "A_acm",
                "mode": "acm",
                "difficulty": diff,
                "contest_date": r["contest_date"][:10],
                "title": r["question_title"],
                "prompt": make_prompt_messages(user_prompt),
                "sig_json": "",
                "cases_json": json.dumps(clean_cases, ensure_ascii=False),
            }
        )
        counts[diff] += 1
        if len(selected) >= max_items:
            break

    return selected


def build_external_train_items(
    holdout_tokens: list[tuple[str, set[str]]],
    verifier_url: str,
    client: httpx.Client,
    target_total: int = 1250,
    seed: int = 42,
) -> list[dict[str, Any]]:
    rng = random.Random(seed)
    candidates: list[dict[str, Any]] = []
    seen_fn_names: set[str] = set()
    holdout_names = {nm.lower() for nm, _ in holdout_tokens if nm}

    def collides_with_holdout(fn_name: str, text: str) -> bool:
        if fn_name.lower() in holdout_names:
            return True
        toks = tokenize_for_dedup(text)
        for _nm, htoks in holdout_tokens:
            if jaccard(toks, htoks) >= 0.45:
                return True
        return False

    endpoint = os.environ.get("HF_ENDPOINT", "https://hf-mirror.com")

    # 1. MBPP train/validation/prompt (never test split)
    for mbpp_file in [
        "sanitized/train-00000-of-00001.parquet",
        "full/train-00000-of-00001.parquet",
        "full/validation-00000-of-00001.parquet",
        "full/prompt-00000-of-00001.parquet",
    ]:
        p = hf_hub_download("google-research-datasets/mbpp", mbpp_file, repo_type="dataset", endpoint=endpoint)
        tbl = pq.read_table(p)
        cols = set(tbl.column_names)
        for i in range(tbl.num_rows):
            tid = str(tbl["task_id"][i].as_py())
            prompt_txt = str(tbl["prompt"][i].as_py() if "prompt" in cols else tbl["text"][i].as_py())
            code_txt = str(tbl["code"][i].as_py())
            tlist = tbl["test_list"][i].as_py()
            if isinstance(tlist, str):
                try:
                    tlist = ast.literal_eval(tlist)
                except Exception:
                    continue
            if not isinstance(tlist, list) or not tlist:
                continue
            try:
                tree = ast.parse(code_txt)
            except SyntaxError:
                continue
            fn_defs = [n for n in tree.body if isinstance(n, ast.FunctionDef)]
            if len(fn_defs) != 1:
                continue
            fn_def = fn_defs[0]
            fn_name = fn_def.name
            if fn_name in seen_fn_names or collides_with_holdout(fn_name, prompt_txt):
                continue
            param_names = [a.arg for a in fn_def.args.args]
            parsed_cases = _parse_assert_cases([str(x) for x in tlist], fn_name)
            conv = _convert_single_func_to_leetcode(fn_name, param_names, code_txt, parsed_cases)
            if not conv:
                continue
            starter, sig, cases, wrapped_ref = conv
            seen_fn_names.add(fn_name)
            candidates.append(
                {
                    "item_id": f"mbpp:{tid}",
                    "problem_id": f"mbpp:{tid}",
                    "source": "mbpp_train",
                    "task_type": "A_from_scratch",
                    "mode": "leetcode",
                    "prompt_text": f"Python Coding Task [MBPP #{tid}]:\n{prompt_txt}\n\nImplement the solution using this exact class and method:\n```python\n{starter}\n        pass\n```",
                    "sig": sig,
                    "cases": cases,
                    "ref_code": wrapped_ref,
                }
            )

    # 2. KodCode-Light-RL-10K (exclude 'Leetcode' subset to guarantee zero Hot100 overlap)
    p_kod = hf_hub_download("KodCode/KodCode-Light-RL-10K", "data/train-00000-of-00001.parquet", repo_type="dataset", endpoint=endpoint)
    ktbl = pq.read_table(p_kod)
    indices = list(range(ktbl.num_rows))
    rng.shuffle(indices)

    for i in indices:
        if len(candidates) >= int(target_total * 1.45):
            break
        subset = str(ktbl["subset"][i].as_py())
        if subset == "Leetcode":
            continue
        if str(ktbl["r1_correctness"][i].as_py()) != "True":
            continue
        qid = str(ktbl["question_id"][i].as_py())
        q_txt = str(ktbl["question"][i].as_py())
        if len(q_txt) > 2200:
            continue
        sol_txt = str(ktbl["solution"][i].as_py())
        test_txt = str(ktbl["test"][i].as_py())
        tinfo = ktbl["test_info"][i].as_py()
        if not isinstance(tinfo, list) or len(tinfo) != 1:
            continue
        fn_name = str(tinfo[0].get("function_name", ""))
        if not fn_name or fn_name in seen_fn_names or collides_with_holdout(fn_name, q_txt):
            continue
        try:
            tree = ast.parse(sol_txt)
        except SyntaxError:
            continue
        fn_defs = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == fn_name]
        if len(fn_defs) != 1:
            continue
        param_names = [a.arg for a in fn_defs[0].args.args]
        parsed_cases = _parse_assert_cases([test_txt], fn_name)
        if len(parsed_cases) < 3:
            continue
        conv = _convert_single_func_to_leetcode(fn_name, param_names, sol_txt, parsed_cases)
        if not conv:
            continue
        starter, sig, cases, wrapped_ref = conv
        seen_fn_names.add(fn_name)
        candidates.append(
            {
                "item_id": f"kodcode:{qid}",
                "problem_id": f"kodcode:{qid}",
                "source": f"kodcode_{subset}",
                "task_type": "A_from_scratch",
                "mode": "leetcode",
                "prompt_text": f"Python Coding Task [{qid}]:\n{q_txt}\n\nImplement the solution using this exact class and method:\n```python\n{starter}\n        pass\n```",
                "sig": sig,
                "cases": cases,
                "ref_code": wrapped_ref,
            }
        )

    # Verify every external candidate against :18090 so only 100% solvable items enter train.parquet
    verified: list[dict[str, Any]] = []
    batch_size = 64
    for start in range(0, len(candidates), batch_size):
        if len(verified) >= target_total:
            break
        chunk = candidates[start : start + batch_size]
        items = [
            {
                "item_id": c["item_id"],
                "problem_id": c["problem_id"],
                "lang": "python",
                "mode": "leetcode",
                "code": c["ref_code"],
                "sig": c["sig"],
                "cases": c["cases"],
            }
            for c in chunk
        ]
        resp = client.post(
            verifier_url,
            json={"timeout_ms": 1500, "total_ms": 4000, "memory_mb": 512, "items": items},
        )
        resp.raise_for_status()
        for c, vr in zip(chunk, resp.json().get("results", []), strict=True):
            if vr.get("full_passed"):
                verified.append(
                    {
                        "item_id": c["item_id"],
                        "problem_id": c["problem_id"],
                        "source": c["source"],
                        "task_type": c["task_type"],
                        "mode": c["mode"],
                        "prompt": make_prompt_messages(c["prompt_text"]),
                        "sig_json": json.dumps(c["sig"], ensure_ascii=False),
                        "cases_json": json.dumps(c["cases"], ensure_ascii=False),
                    }
                )
                if len(verified) >= target_total:
                    break

    return verified


def write_parquet(rows: list[dict[str, Any]], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    table = pa.Table.from_pylist(rows)
    pq.write_table(table, path)


def main() -> int:
    parser = argparse.ArgumentParser(description="Build frozen 70/30 split and RLVR Parquet datasets.")
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    parser.add_argument("--verifier-url", type=str, default=DEFAULT_VERIFIER_URL)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--external-target", type=int, default=1200)
    parser.add_argument("--force-resplit", action="store_true")
    parser.add_argument("--freeze-only", action="store_true")
    args = parser.parse_args()

    units = load_all_units()
    manifest = build_or_verify_split_manifest(units, seed=args.seed, force=args.force_resplit)
    print(f"[split] Frozen manifest: {manifest['counts']}, sha256={manifest['manifest_sha256'][:12]}")

    if args.freeze_only:
        return 0

    train_id_set = set(manifest["train_ids"])
    holdout_id_set = set(manifest["holdout_ids"])
    assert train_id_set.isdisjoint(holdout_id_set)

    train_units = [u for u in units if u["unit_id"] in train_id_set]
    holdout_units = [u for u in units if u["unit_id"] in holdout_id_set]

    client = httpx.Client(timeout=httpx.Timeout(120.0, connect=5.0))
    try:
        # 1. Load LiveCodeBench external holdout first so we can deduplicate train against it
        lcb_rows = load_lcb_holdout(max_items=40)
        print(f"[lcb] Selected {len(lcb_rows)} LiveCodeBench v6 holdout items")

        # 2. Build Coding-Dance Train rows (Task A + Task B)
        cd_train_rows: list[dict[str, Any]] = []
        for u in train_units:
            for v in (0, 1):
                cd_train_rows.append(
                    {
                        "item_id": f"cd_train_A:{u['unit_id']}:v{v}",
                        "problem_id": u["unit_id"],
                        "source": f"coding_dance_{u['kind']}",
                        "task_type": "A_from_scratch",
                        "mode": "leetcode",
                        "prompt": make_prompt_messages(format_task_a_prompt(u, variant=v)),
                        "sig_json": json.dumps(u["sig"], ensure_ascii=False),
                        "cases_json": "",
                    }
                )

        train_mutants = verify_and_select_mutants(train_units, args.verifier_url, max_per_unit=3, client=client)
        for u in train_units:
            for m_idx, (tag, mcode, fail_summary) in enumerate(train_mutants.get(u["unit_id"], [])):
                cd_train_rows.append(
                    {
                        "item_id": f"cd_train_B:{u['unit_id']}:{m_idx}",
                        "problem_id": u["unit_id"],
                        "source": f"coding_dance_{u['kind']}",
                        "task_type": "B_bug_fix",
                        "mode": "leetcode",
                        "prompt": make_prompt_messages(format_task_b_prompt(u, mcode, fail_summary)),
                        "sig_json": json.dumps(u["sig"], ensure_ascii=False),
                        "cases_json": "",
                    }
                )
        print(f"[cd-train] Built {len(cd_train_rows)} Coding-Dance train rows (Task A + verified Task B)")

        # 3. Build Coding-Dance Frozen Holdout rows (Task A for all 46 + Task B for Hot 30)
        val_rows: list[dict[str, Any]] = []
        for u in holdout_units:
            val_rows.append(
                {
                    "item_id": f"cd_holdout_A:{u['unit_id']}",
                    "problem_id": u["unit_id"],
                    "source": f"coding_dance_{u['kind']}",
                    "task_type": "A_from_scratch",
                    "mode": "leetcode",
                    "prompt": make_prompt_messages(format_task_a_prompt(u, variant=0)),
                    "sig_json": json.dumps(u["sig"], ensure_ascii=False),
                    "cases_json": "",
                }
            )
        hold_hot_units = [u for u in holdout_units if u["kind"] == "hot"]
        hold_mutants = verify_and_select_mutants(hold_hot_units, args.verifier_url, max_per_unit=1, client=client)
        for u in hold_hot_units:
            muts = hold_mutants.get(u["unit_id"], [])
            if muts:
                _tag, mcode, fail_summary = muts[0]
                val_rows.append(
                    {
                        "item_id": f"cd_holdout_B:{u['unit_id']}",
                        "problem_id": u["unit_id"],
                        "source": f"coding_dance_{u['kind']}",
                        "task_type": "B_bug_fix",
                        "mode": "leetcode",
                        "prompt": make_prompt_messages(format_task_b_prompt(u, mcode, fail_summary)),
                        "sig_json": json.dumps(u["sig"], ensure_ascii=False),
                        "cases_json": "",
                    }
                )
        print(f"[cd-holdout] Built {len(val_rows)} frozen Coding-Dance holdout rows")

        # 4. External train expansion (MBPP + KodCode), strictly deduplicated against Holdout + LCB
        holdout_fp: list[tuple[str, set[str]]] = []
        for u in holdout_units:
            fn_nm = u["sig"].get("fn") or u["sig"].get("cls") or ""
            holdout_fp.append((fn_nm, tokenize_for_dedup(u["name"] + " " + u["statement"])))
        for lcb in lcb_rows:
            holdout_fp.append((lcb["title"], tokenize_for_dedup(lcb["title"] + " " + lcb["prompt"][1]["content"])))

        ext_rows = build_external_train_items(
            holdout_tokens=holdout_fp,
            verifier_url=args.verifier_url,
            client=client,
            target_total=args.external_target,
            seed=args.seed,
        )
        print(f"[external] Built {len(ext_rows)} verified external train rows (MBPP + KodCode)")

        all_train_rows = cd_train_rows + ext_rows
        rng = random.Random(args.seed)
        rng.shuffle(all_train_rows)

        # Final decontamination assertion: zero holdout problem_id in train
        train_pids = {r["problem_id"] for r in all_train_rows}
        overlap = train_pids & holdout_id_set
        assert not overlap, f"FATAL LEAKAGE: holdout IDs found in train: {overlap}"

        train_path = args.out_dir / "train.parquet"
        val_path = args.out_dir / "val_holdout.parquet"
        lcb_path = args.out_dir / "lcb_holdout.parquet"
        write_parquet(all_train_rows, train_path)
        write_parquet(val_rows, val_path)
        write_parquet(lcb_rows, lcb_path)

        stats = {
            "manifest_sha256": manifest["manifest_sha256"],
            "split_counts": manifest["counts"],
            "train_total": len(all_train_rows),
            "train_by_source": {
                src: sum(1 for r in all_train_rows if r["source"] == src)
                for src in sorted({r["source"] for r in all_train_rows})
            },
            "train_by_task_type": {
                tt: sum(1 for r in all_train_rows if r["task_type"] == tt)
                for tt in sorted({r["task_type"] for r in all_train_rows})
            },
            "val_holdout_total": len(val_rows),
            "val_holdout_by_task_type": {
                tt: sum(1 for r in val_rows if r["task_type"] == tt)
                for tt in sorted({r["task_type"] for r in val_rows})
            },
            "lcb_holdout_total": len(lcb_rows),
            "paths": {
                "train_parquet": str(train_path),
                "val_holdout_parquet": str(val_path),
                "lcb_holdout_parquet": str(lcb_path),
            },
        }
        (RLVR_DIR / "dataset_stats.json").write_text(json.dumps(stats, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(json.dumps(stats, indent=2, ensure_ascii=False))
    finally:
        client.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
