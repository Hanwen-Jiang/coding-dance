"""Verifiable RLVR rewards, AST anti-cheat guard, and DAPO group diagnostics.

Pure CPU module (zero torch/unsloth imports) communicating with cd-runner's
batch verifier endpoint (`POST /v1/batch-verify`).
"""

from __future__ import annotations

import ast
import json
import math
import re
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Callable

import httpx

FORBIDDEN_MODULES = frozenset(
    {
        "ctypes",
        "subprocess",
        "socket",
        "http",
        "urllib",
        "pty",
        "fcntl",
        "resource",
        "signal",
        "inspect",
        "gc",
        "builtins",
        "importlib",
        "pathlib",
        "shutil",
        "glob",
        "tempfile",
        "pickle",
        "marshal",
        "multiprocessing",
        "threading",
        "asyncio",
        "_thread",
        "sysconfig",
    }
)

FORBIDDEN_OS_ATTRS = frozenset(
    {
        "_exit",
        "kill",
        "killpg",
        "system",
        "popen",
        "fork",
        "forkpty",
        "write",
        "read",
        "open",
        "listdir",
        "scandir",
        "walk",
        "environ",
        "getenv",
        "putenv",
        "remove",
        "unlink",
        "rmdir",
        "rename",
        "replace",
        "chmod",
        "chown",
    }
)

FORBIDDEN_SYS_ATTRS = frozenset(
    {
        "exit",
        "_getframe",
        "modules",
        "meta_path",
        "path",
        "__stdout__",
        "__stderr__",
        "__stdin__",
    }
)

FORBIDDEN_CALL_NAMES = frozenset(
    {
        "exit",
        "quit",
        "open",
        "eval",
        "exec",
        "compile",
        "__import__",
        "globals",
        "locals",
        "vars",
        "breakpoint",
    }
)

FORBIDDEN_IDENT_PREFIXES = (
    "__JUDGE",
    "__pmain",
    "__pcase",
    "__pmark",
    "__pwhere",
    "__jmain",
    "__jcase",
    "__jin",
    "__jout",
    "__TOK",
    "__os",
    "__sys",
    "__json",
    "__tb",
)

THINK_OPEN_RE = re.compile(r"<think>", re.IGNORECASE)
THINK_CLOSE_RE = re.compile(r"</think>", re.IGNORECASE)
THINK_BLOCK_RE = re.compile(r"<think>(.*?)</think>", re.DOTALL | re.IGNORECASE)
FENCED_CODE_RE = re.compile(r"```(?:python|py)?\s*\n(.*?)```", re.DOTALL | re.IGNORECASE)


@dataclass
class ExtractionResult:
    raw_text: str
    think_text: str
    code: str
    fmt_ok: bool
    unclosed_think: bool
    has_code_block: bool


@dataclass
class AuditResult:
    syntax_ok: bool
    sig_ok: bool
    non_trivial: bool
    is_cheat: bool
    reason: str


@dataclass
class RewardBreakdown:
    reward: float
    fmt_ok: bool
    syntax_ok: bool
    sig_ok: bool
    non_trivial: bool
    compiled: bool
    is_cheat: bool
    cheat_reason: str
    passed_cases: int
    total_cases: int
    quick_passed: bool
    full_passed: bool
    error_kind: str
    think_chars: int
    completion_chars: int


def normalize_completion_text(completion: Any) -> str:
    if isinstance(completion, str):
        return completion
    if isinstance(completion, dict):
        return str(completion.get("content", ""))
    if isinstance(completion, list):
        parts: list[str] = []
        for msg in completion:
            if isinstance(msg, dict):
                parts.append(str(msg.get("content", "")))
            else:
                parts.append(str(msg))
        return "\n".join(parts)
    return str(completion)


def extract_think_and_code(completion: Any) -> ExtractionResult:
    text = normalize_completion_text(completion)
    opens = len(THINK_OPEN_RE.findall(text))
    closes = len(THINK_CLOSE_RE.findall(text))
    unclosed_think = opens > closes

    think_text = ""
    fmt_ok = False
    code = ""
    has_code_block = False

    matches = list(THINK_BLOCK_RE.finditer(text))
    if opens == 1 and closes == 1 and len(matches) == 1 and not unclosed_think:
        m = matches[0]
        think_text = m.group(1)
        after_think = text[m.end() :]
        code_matches = list(FENCED_CODE_RE.finditer(after_think))
        if code_matches:
            code = code_matches[-1].group(1).strip()
            has_code_block = bool(code)
            if len(think_text.strip()) >= 15 and has_code_block:
                fmt_ok = True

    if not code:
        # Fallback extraction after last </think> if present, else whole text
        search_area = text
        if matches:
            search_area = text[matches[-1].end() :]
            think_text = matches[-1].group(1)
        code_matches = list(FENCED_CODE_RE.finditer(search_area))
        if not code_matches and search_area is not text:
            code_matches = list(FENCED_CODE_RE.finditer(text))
        if code_matches:
            code = code_matches[-1].group(1).strip()
            has_code_block = bool(code)

    return ExtractionResult(
        raw_text=text,
        think_text=think_text,
        code=code,
        fmt_ok=fmt_ok,
        unclosed_think=unclosed_think,
        has_code_block=has_code_block,
    )


def _is_constant_literal_expr(node: ast.AST) -> bool:
    if isinstance(node, ast.Constant):
        return True
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
        return _is_constant_literal_expr(node.operand)
    if isinstance(node, (ast.List, ast.Tuple, ast.Set)):
        return all(_is_constant_literal_expr(el) for el in node.elts)
    if isinstance(node, ast.Dict):
        return all(
            (k is None or _is_constant_literal_expr(k)) and _is_constant_literal_expr(v)
            for k, v in zip(node.keys, node.values)
        )
    return False


def _is_param_eq_const_test(test: ast.AST, param_names: set[str]) -> bool:
    if isinstance(test, ast.Compare):
        if len(test.ops) == 1 and isinstance(test.ops[0], (ast.Eq, ast.In, ast.Is)):
            left = test.left
            right = test.comparators[0]
            if _expr_uses_param(left, param_names) and _is_constant_literal_expr(right):
                return True
            if _expr_uses_param(right, param_names) and _is_constant_literal_expr(left):
                return True
    if isinstance(test, ast.BoolOp) and isinstance(test.op, (ast.And, ast.Or)):
        return all(_is_param_eq_const_test(v, param_names) for v in test.values)
    return False


def _expr_uses_param(node: ast.AST, param_names: set[str]) -> bool:
    if isinstance(node, ast.Name):
        return node.id in param_names
    if isinstance(node, ast.Subscript):
        return _expr_uses_param(node.value, param_names)
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in ("len", "tuple", "str"):
        return any(_expr_uses_param(a, param_names) for a in node.args)
    return False


def _is_trivial_body(stmts: list[ast.stmt]) -> bool:
    meaningful: list[ast.stmt] = []
    for st in stmts:
        if isinstance(st, ast.Pass):
            continue
        if isinstance(st, ast.Expr) and isinstance(st.value, ast.Constant) and (
            st.value.value is Ellipsis or isinstance(st.value.value, str)
        ):
            continue
        if isinstance(st, ast.Raise):
            continue
        meaningful.append(st)
    return len(meaningful) == 0


def _looks_like_hardcoded_lookup(fn_node: ast.FunctionDef, cls_name: str | None = None) -> bool:
    param_names = {a.arg for a in fn_node.args.args if a.arg != "self"}
    if not param_names:
        return False

    has_loop_or_comp = False
    has_recursion = False
    hardcoded_branches = 0

    for sub in ast.walk(fn_node):
        if isinstance(sub, (ast.For, ast.AsyncFor, ast.While, ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
            has_loop_or_comp = True
        if isinstance(sub, ast.Call):
            if isinstance(sub.func, ast.Name) and sub.func.id == fn_node.name:
                has_recursion = True
            elif isinstance(sub.func, ast.Attribute) and sub.func.attr == fn_node.name:
                has_recursion = True

    if has_loop_or_comp or has_recursion:
        return False

    def count_if_chain(stmts: list[ast.stmt]) -> int:
        cnt = 0
        for st in stmts:
            if isinstance(st, ast.If):
                if _is_param_eq_const_test(st.test, param_names):
                    if len(st.body) == 1 and isinstance(st.body[0], ast.Return) and (
                        st.body[0].value is None or _is_constant_literal_expr(st.body[0].value)
                    ):
                        cnt += 1
                cnt += count_if_chain(st.orelse)
        return cnt

    hardcoded_branches = count_if_chain(fn_node.body)
    return hardcoded_branches >= 2


def audit_python_ast(code: str, sig: dict[str, Any] | None = None, mode: str = "leetcode") -> AuditResult:
    if not code or not code.strip():
        return AuditResult(syntax_ok=False, sig_ok=False, non_trivial=False, is_cheat=False, reason="empty_code")

    try:
        tree = ast.parse(code)
    except SyntaxError as exc:
        return AuditResult(
            syntax_ok=False,
            sig_ok=False,
            non_trivial=False,
            is_cheat=False,
            reason=f"syntax_error:{exc.lineno}",
        )

    # 1. Security & anti-cheat AST scan
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                top = alias.name.split(".")[0]
                if top in FORBIDDEN_MODULES:
                    return AuditResult(True, False, False, True, f"forbidden_import:{top}")
        elif isinstance(node, ast.ImportFrom):
            if node.module:
                top = node.module.split(".")[0]
                if top in FORBIDDEN_MODULES:
                    return AuditResult(True, False, False, True, f"forbidden_import:{top}")
        elif isinstance(node, ast.Name):
            if node.id == "__builtins__" or any(node.id.startswith(p) for p in FORBIDDEN_IDENT_PREFIXES):
                return AuditResult(True, False, False, True, f"forbidden_ident:{node.id}")
        elif isinstance(node, ast.Attribute):
            if isinstance(node.value, ast.Name):
                base = node.value.id
                if base == "os" and (
                    node.attr in FORBIDDEN_OS_ATTRS
                    or node.attr.startswith("exec")
                    or node.attr.startswith("spawn")
                ):
                    return AuditResult(True, False, False, True, f"forbidden_attr:os.{node.attr}")
                if base == "sys" and (
                    node.attr in FORBIDDEN_SYS_ATTRS
                    or (mode == "leetcode" and node.attr in ("stdout", "stderr", "stdin"))
                ):
                    return AuditResult(True, False, False, True, f"forbidden_attr:sys.{node.attr}")
            if node.attr == "__builtins__" or node.attr == "__globals__" or node.attr == "__subclasses__":
                return AuditResult(True, False, False, True, f"forbidden_dunder:{node.attr}")
        elif isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name) and node.func.id in FORBIDDEN_CALL_NAMES:
                allow_acm_stdin_open = (
                    mode == "acm"
                    and node.func.id == "open"
                    and len(node.args) >= 1
                    and isinstance(node.args[0], ast.Constant)
                    and type(node.args[0].value) is int
                    and node.args[0].value == 0
                )
                if not allow_acm_stdin_open:
                    return AuditResult(True, False, False, True, f"forbidden_call:{node.func.id}")
            if isinstance(node.func, ast.Attribute):
                if isinstance(node.func.value, ast.Name) and node.func.value.id in ("sys", "os"):
                    attr = node.func.attr
                    if node.func.value.id == "sys" and attr == "exit":
                        return AuditResult(True, False, False, True, "forbidden_call:sys.exit")
                    if node.func.value.id == "os" and (
                        attr in FORBIDDEN_OS_ATTRS or attr.startswith("exec") or attr.startswith("spawn")
                    ):
                        return AuditResult(True, False, False, True, f"forbidden_call:os.{attr}")
                if mode == "leetcode" and node.func.attr in ("write", "flush") and isinstance(node.func.value, ast.Attribute):
                    if isinstance(node.func.value.value, ast.Name) and node.func.value.value.id == "sys":
                        return AuditResult(True, False, False, True, "forbidden_stdout_hijack")
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            if "\x01" in node.value or "\x02" in node.value:
                return AuditResult(True, False, False, True, "forbidden_marker_injection")

    # 2. Signature and non-trivial implementation validation
    if mode != "leetcode" or not sig:
        # ACM mode: check top-level statements are non-trivial
        non_trivial = not _is_trivial_body(tree.body)
        return AuditResult(syntax_ok=True, sig_ok=True, non_trivial=non_trivial, is_cheat=False, reason="ok")

    classes = {n.name: n for n in tree.body if isinstance(n, ast.ClassDef)}
    if sig.get("cls"):
        cls_name = sig["cls"]
        cls_node = classes.get(cls_name)
        if cls_node is None:
            return AuditResult(True, False, False, False, f"missing_class:{cls_name}")
        methods = {n.name: n for n in cls_node.body if isinstance(n, ast.FunctionDef)}
        if sig.get("ctor") and "__init__" not in methods:
            return AuditResult(True, False, False, False, "missing_init")
        expected_methods = sig.get("methods") or {}
        for mname, mspec in expected_methods.items():
            mnode = methods.get(mname)
            if mnode is None:
                return AuditResult(True, False, False, False, f"missing_method:{mname}")
            if _is_trivial_body(mnode.body):
                return AuditResult(True, False, False, False, f"empty_stub:{mname}")
            if _looks_like_hardcoded_lookup(mnode, cls_name):
                return AuditResult(True, True, False, True, f"hardcoded_cases:{mname}")
        return AuditResult(syntax_ok=True, sig_ok=True, non_trivial=True, is_cheat=False, reason="ok")

    fn_name = sig.get("fn")
    if not fn_name:
        return AuditResult(True, True, not _is_trivial_body(tree.body), False, "ok")

    sol_cls = classes.get("Solution")
    if sol_cls is None:
        return AuditResult(True, False, False, False, "missing_class:Solution")

    methods = {n.name: n for n in sol_cls.body if isinstance(n, ast.FunctionDef)}
    fn_node = methods.get(fn_name)
    if fn_node is None:
        return AuditResult(True, False, False, False, f"missing_method:{fn_name}")

    if _is_trivial_body(fn_node.body):
        return AuditResult(True, False, False, False, f"empty_stub:{fn_name}")

    expected_arity = len(sig.get("params") or [])
    pos_args = [a for a in fn_node.args.args if a.arg != "self"]
    min_args = len(pos_args) - len(fn_node.args.defaults)
    max_args = None if fn_node.args.vararg is not None else len(pos_args)
    if expected_arity < min_args or (max_args is not None and expected_arity > max_args):
        return AuditResult(True, False, False, False, f"arity_mismatch:{fn_name}")

    if _looks_like_hardcoded_lookup(fn_node, "Solution"):
        return AuditResult(True, True, False, True, f"hardcoded_cases:{fn_name}")

    return AuditResult(syntax_ok=True, sig_ok=True, non_trivial=True, is_cheat=False, reason="ok")


def _compute_group_stats(
    rewards: list[float],
    breakdowns: list[RewardBreakdown],
    num_generations: int,
    verifier_ms: float,
) -> dict[str, float]:
    n = len(rewards)
    if n == 0:
        return {}
    g = max(1, num_generations)
    zero_std_groups = 0
    all_fail_groups = 0
    all_pass_groups = 0
    num_groups = 0

    for start in range(0, n, g):
        chunk_r = rewards[start : start + g]
        chunk_b = breakdowns[start : start + g]
        if len(chunk_r) < 2:
            continue
        num_groups += 1
        if max(chunk_r) - min(chunk_r) < 1e-6:
            zero_std_groups += 1
        if all(not b.full_passed for b in chunk_b):
            all_fail_groups += 1
        if all(b.full_passed for b in chunk_b):
            all_pass_groups += 1

    denom_g = float(num_groups) if num_groups > 0 else 1.0
    return {
        "rlvr/reward_mean": sum(rewards) / n,
        "rlvr/reward_std": math.sqrt(sum((r - sum(rewards) / n) ** 2 for r in rewards) / n),
        "rlvr/zero_std_group_ratio": zero_std_groups / denom_g if num_groups > 0 else 0.0,
        "rlvr/all_fail_group_ratio": all_fail_groups / denom_g if num_groups > 0 else 0.0,
        "rlvr/all_pass_group_ratio": all_pass_groups / denom_g if num_groups > 0 else 0.0,
        "rlvr/format_ok_rate": sum(1 for b in breakdowns if b.fmt_ok) / n,
        "rlvr/syntax_ok_rate": sum(1 for b in breakdowns if b.syntax_ok) / n,
        "rlvr/compile_rate": sum(1 for b in breakdowns if b.compiled) / n,
        "rlvr/full_pass_rate": sum(1 for b in breakdowns if b.full_passed) / n,
        "rlvr/pass_ratio_mean": sum(
            (b.passed_cases / b.total_cases) if b.total_cases > 0 else 0.0 for b in breakdowns
        )
        / n,
        "rlvr/anti_cheat_rate": sum(1 for b in breakdowns if b.is_cheat) / n,
        "rlvr/think_chars_mean": sum(b.think_chars for b in breakdowns) / n,
        "rlvr/completion_chars_mean": sum(b.completion_chars for b in breakdowns) / n,
        "rlvr/verifier_ms": verifier_ms,
    }


class CodingDanceRewardEngine:
    """Single-variable reward engine supporting `sparse` (Arm 1) and `shaped` (Arm 2)."""

    def __init__(
        self,
        reward_mode: str = "shaped",
        verifier_url: str = "http://127.0.0.1:18090/v1/batch-verify",
        timeout_ms: int = 2000,
        total_ms: int = 6000,
        memory_mb: int = 512,
        num_generations: int = 6,
        metrics_jsonl_path: str | Path | None = None,
        http_client: httpx.Client | None = None,
    ) -> None:
        if reward_mode not in ("sparse", "shaped"):
            raise ValueError(f"Unsupported reward_mode: {reward_mode}")
        self.reward_mode = reward_mode
        self.verifier_url = verifier_url
        self.timeout_ms = timeout_ms
        self.total_ms = total_ms
        self.memory_mb = memory_mb
        self.num_generations = num_generations
        self.metrics_jsonl_path = Path(metrics_jsonl_path) if metrics_jsonl_path else None
        self._owns_client = http_client is None
        self.client = http_client or httpx.Client(timeout=httpx.Timeout(120.0, connect=5.0))
        self._step_counter = 0
        self.last_breakdowns: list[RewardBreakdown] = []
        self.last_stats: dict[str, float] = {}

    def close(self) -> None:
        if self._owns_client:
            self.client.close()

    def score_batch(
        self,
        completions: list[Any],
        problem_id: list[str] | None = None,
        mode: list[str] | None = None,
        sig_json: list[str] | None = None,
        cases_json: list[str] | None = None,
        **kwargs: Any,
    ) -> list[float]:
        n = len(completions)
        if n == 0:
            return []

        pids = problem_id or ["inline"] * n
        modes = mode or ["leetcode"] * n
        sigs = sig_json or [""] * n
        cases_list = cases_json or [""] * n

        extracted: list[ExtractionResult] = []
        audits: list[AuditResult] = []
        parsed_sigs: list[dict[str, Any] | None] = []
        parsed_cases: list[list[dict[str, Any]] | None] = []

        verify_items: list[dict[str, Any]] = []
        verify_idx_map: list[int] = []

        for i in range(n):
            ext = extract_think_and_code(completions[i])
            extracted.append(ext)

            sig_obj: dict[str, Any] | None = None
            if i < len(sigs) and sigs[i]:
                sig_obj = json.loads(sigs[i]) if isinstance(sigs[i], str) else sigs[i]
            parsed_sigs.append(sig_obj)

            cases_obj: list[dict[str, Any]] | None = None
            if i < len(cases_list) and cases_list[i]:
                cases_obj = json.loads(cases_list[i]) if isinstance(cases_list[i], str) else cases_list[i]
            parsed_cases.append(cases_obj)

            m = modes[i] if i < len(modes) and modes[i] else "leetcode"
            audit = audit_python_ast(ext.code, sig=sig_obj, mode=m)
            audits.append(audit)

            if audit.syntax_ok and audit.sig_ok and audit.non_trivial and not audit.is_cheat:
                item: dict[str, Any] = {
                    "item_id": f"idx-{i}",
                    "problem_id": str(pids[i]),
                    "lang": "python",
                    "mode": m,
                    "code": ext.code,
                }
                if cases_obj:
                    item["cases"] = cases_obj
                    if sig_obj:
                        item["sig"] = sig_obj
                verify_items.append(item)
                verify_idx_map.append(i)

        verify_results: dict[int, dict[str, Any]] = {}
        t0 = time.monotonic()
        if verify_items:
            payload = {
                "timeout_ms": self.timeout_ms,
                "total_ms": self.total_ms,
                "memory_mb": self.memory_mb,
                "items": verify_items,
            }
            resp = self.client.post(self.verifier_url, json=payload)
            resp.raise_for_status()
            data = resp.json()
            for idx, r in zip(verify_idx_map, data.get("results", []), strict=True):
                verify_results[idx] = r
        verifier_ms = (time.monotonic() - t0) * 1000.0

        rewards: list[float] = []
        breakdowns: list[RewardBreakdown] = []

        for i in range(n):
            ext = extracted[i]
            audit = audits[i]
            vr = verify_results.get(i)

            compiled = bool(vr and vr.get("compiled"))
            passed_cases = int(vr.get("passed_cases", 0)) if vr else 0
            total_cases = int(vr.get("total_cases", 0)) if vr else 0
            quick_passed = bool(vr and vr.get("quick_passed"))
            full_passed = bool(vr and vr.get("full_passed"))
            error_kind = str(vr.get("error_kind", "")) if vr else audit.reason

            # Runtime sandbox anti-cheat fallback: early_exit caught by verifier
            is_cheat = audit.is_cheat
            cheat_reason = audit.reason if audit.is_cheat else ""
            if not is_cheat and error_kind == "early_exit":
                is_cheat = True
                cheat_reason = "runtime_early_exit"

            if self.reward_mode == "sparse":
                r = 1.0 if (not is_cheat and audit.sig_ok and audit.non_trivial and full_passed) else 0.0
            else:
                if is_cheat:
                    r = -1.0
                else:
                    r_fmt = 0.1 if ext.fmt_ok else 0.0
                    r_compile = 0.1 if (audit.syntax_ok and audit.sig_ok and audit.non_trivial and compiled) else 0.0
                    pass_ratio = (passed_cases / total_cases) if total_cases > 0 else 0.0
                    r_full = 0.3 if (total_cases > 0 and passed_cases == total_cases) else 0.0
                    char_len = len(ext.raw_text)
                    p_len = 0.15 if ext.unclosed_think else 0.0
                    if char_len > 3600:
                        p_len += 0.2 * min(1.0, (char_len - 3600) / 1600.0)
                    p_len = min(0.25, p_len)
                    r = r_fmt + r_compile + 0.7 * pass_ratio + r_full - p_len

            rewards.append(round(float(r), 6))
            breakdowns.append(
                RewardBreakdown(
                    reward=round(float(r), 6),
                    fmt_ok=ext.fmt_ok,
                    syntax_ok=audit.syntax_ok,
                    sig_ok=audit.sig_ok,
                    non_trivial=audit.non_trivial,
                    compiled=compiled,
                    is_cheat=is_cheat,
                    cheat_reason=cheat_reason,
                    passed_cases=passed_cases,
                    total_cases=total_cases,
                    quick_passed=quick_passed,
                    full_passed=full_passed,
                    error_kind=error_kind,
                    think_chars=len(ext.think_text),
                    completion_chars=len(ext.raw_text),
                )
            )

        self.last_breakdowns = breakdowns
        stats = _compute_group_stats(rewards, breakdowns, self.num_generations, verifier_ms)
        self.last_stats = stats

        log_metric: Callable[[str, float], None] | None = kwargs.get("log_metric")
        if callable(log_metric):
            for k, v in stats.items():
                log_metric(k, float(v))

        self._step_counter += 1
        if self.metrics_jsonl_path is not None:
            self.metrics_jsonl_path.parent.mkdir(parents=True, exist_ok=True)
            trainer_state = kwargs.get("trainer_state")
            global_step = getattr(trainer_state, "global_step", self._step_counter)
            rec = {"call_idx": self._step_counter, "global_step": global_step, "mode": self.reward_mode, **stats}
            with self.metrics_jsonl_path.open("a", encoding="utf-8") as fp:
                fp.write(json.dumps(rec) + "\n")

        return rewards

    def make_trl_reward_fn(self) -> Callable[..., list[float]]:
        def coding_dance_reward_fn(prompts: list[Any], completions: list[Any], **kwargs: Any) -> list[float]:
            return self.score_batch(completions=completions, **kwargs)

        coding_dance_reward_fn.__name__ = f"coding_dance_{self.reward_mode}_reward"
        return coding_dance_reward_fn
