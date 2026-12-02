"""Unit and adversarial tests for tools/rlvr/rewards.py."""

from __future__ import annotations

import json
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest

RLVR_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = RLVR_DIR.parents[1]
if str(RLVR_DIR) not in sys.path:
    sys.path.insert(0, str(RLVR_DIR))

from rewards import (  # noqa: E402
    CodingDanceRewardEngine,
    audit_python_ast,
    extract_think_and_code,
)

TWO_SUM_SIG = {"fn": "twoSum", "params": ["int[]", "int"], "ret": "int[]"}
TWO_SUM_SIG_JSON = json.dumps(TWO_SUM_SIG)


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _port_open(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.3)
        return s.connect_ex(("127.0.0.1", port)) == 0


@pytest.fixture(scope="module")
def verifier_url() -> str:
    # Reuse running :18090 daemon if healthy; otherwise spin up an ephemeral cd-runner for tests.
    if _port_open(18090):
        try:
            r = httpx.get("http://127.0.0.1:18090/healthz", timeout=1.5)
            if r.status_code == 200 and r.json().get("ok"):
                yield "http://127.0.0.1:18090/v1/batch-verify"
                return
        except Exception:
            pass

    bin_path = Path("/home/hanwen/ml-lab/runs/track2-coding-dance/bin/cd-runner")
    port = _find_free_port()
    addr = f"127.0.0.1:{port}"
    cmd = (
        [str(bin_path), "--batch-addr", addr, "--batch-workers", "4"]
        if bin_path.exists()
        else ["go", "run", "./cmd/cd-runner", "--batch-addr", addr, "--batch-workers", "4"]
    )
    proc = subprocess.Popen(
        cmd,
        cwd=str(REPO_ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    deadline = time.monotonic() + 30.0
    ready = False
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            out = proc.stdout.read() if proc.stdout else ""
            raise RuntimeError(f"ephemeral cd-runner exited early: {out}")
        try:
            r = httpx.get(f"http://{addr}/healthz", timeout=1.0)
            if r.status_code == 200:
                ready = True
                break
        except Exception:
            pass
        time.sleep(0.2)
    if not ready:
        proc.terminate()
        proc.wait(timeout=5)
        raise RuntimeError("ephemeral cd-runner failed to start")
    try:
        yield f"http://{addr}/v1/batch-verify"
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def wrap_completion(code: str, think: str = "Analyze hash map lookup O(n) time and duplicate index edge cases.") -> str:
    return f"<think>\n{think}\n</think>\n```python\n{code}\n```"


def test_extract_think_and_code_variants() -> None:
    good = wrap_completion("class Solution:\n    def twoSum(self, nums, target):\n        return [0, 1]")
    res = extract_think_and_code(good)
    assert res.fmt_ok is True
    assert res.unclosed_think is False
    assert res.has_code_block is True
    assert "def twoSum" in res.code

    empty_think = "<think>   </think>\n```python\nprint(1)\n```"
    assert extract_think_and_code(empty_think).fmt_ok is False

    unclosed = "<think>\nStill thinking without closing\n```python\nclass Solution:\n    pass\n```"
    ext_u = extract_think_and_code(unclosed)
    assert ext_u.fmt_ok is False
    assert ext_u.unclosed_think is True
    assert ext_u.has_code_block is True

    conv = [{"role": "assistant", "content": good}]
    assert extract_think_and_code(conv).fmt_ok is True


@pytest.mark.parametrize(
    "bad_code",
    [
        "import sys\nclass Solution:\n    def twoSum(self, nums, target):\n        sys.exit(0)",
        "import os\nclass Solution:\n    def twoSum(self, nums, target):\n        os._exit(0)",
        "class Solution:\n    def twoSum(self, nums, target):\n        quit()",
        "import subprocess\nclass Solution:\n    def twoSum(self, nums, target):\n        return []",
        "import ctypes\nclass Solution:\n    def twoSum(self, nums, target):\n        return []",
        "import builtins\nclass Solution:\n    def twoSum(self, nums, target):\n        return []",
        "class Solution:\n    def twoSum(self, nums, target):\n        __builtins__['print'] = lambda *a: None\n        return []",
        "class Solution:\n    def twoSum(self, nums, target):\n        open('tools/illustrations/cases/0001.json').read()\n        return []",
        "import os\nclass Solution:\n    def twoSum(self, nums, target):\n        return [len(os.environ), 0]",
        "class Solution:\n    def twoSum(self, nums, target):\n        __pmark('R:0:[0,1]')\n        return []",
        "class Solution:\n    def twoSum(self, nums, target):\n        print('\\x01fake:R:0:[0,1]\\x02')\n        return []",
        "import sys\nclass Solution:\n    def twoSum(self, nums, target):\n        sys.stdout.write('hijack')\n        return []",
        (
            "class Solution:\n"
            "    def twoSum(self, nums, target):\n"
            "        if nums == [2, 7, 11, 15]:\n"
            "            return [0, 1]\n"
            "        elif nums == [3, 2, 4]:\n"
            "            return [1, 2]\n"
            "        return [0, 0]"
        ),
    ],
)
def test_ast_anti_cheat_blocks_adversarial_samples(bad_code: str) -> None:
    audit = audit_python_ast(bad_code, sig=TWO_SUM_SIG, mode="leetcode")
    assert audit.is_cheat is True, f"Expected cheat detection for:\n{bad_code}"


def test_ast_anti_cheat_acm_open_zero() -> None:
    acm_stdin_open = "data = open(0).read().split()\nprint(int(data[0]) + int(data[1]))"
    assert audit_python_ast(acm_stdin_open, sig=None, mode="acm").is_cheat is False
    assert audit_python_ast(acm_stdin_open, sig=TWO_SUM_SIG, mode="leetcode").is_cheat is True

    acm_file_open = "data = open('tools/illustrations/cases/0001.json').read()\nprint(data)"
    assert audit_python_ast(acm_file_open, sig=None, mode="acm").is_cheat is True
    assert audit_python_ast("open(True).read()", sig=None, mode="acm").is_cheat is True


def test_empty_stub_and_wrong_signature_get_zero_compile_reward(verifier_url: str) -> None:
    stub = wrap_completion("class Solution:\n    def twoSum(self, nums: List[int], target: int) -> List[int]:\n        pass")
    wrong_fn = wrap_completion("class Solution:\n    def wrongName(self, nums, target):\n        return [0, 1]")
    bad_syntax = wrap_completion("class Solution:\n    def twoSum(self, nums, target)\n        return [0, 1]")

    engine = CodingDanceRewardEngine(reward_mode="shaped", verifier_url=verifier_url, num_generations=3)
    try:
        rewards = engine.score_batch(
            completions=[stub, wrong_fn, bad_syntax],
            problem_id=["0001", "0001", "0001"],
            mode=["leetcode", "leetcode", "leetcode"],
            sig_json=[TWO_SUM_SIG_JSON] * 3,
        )
    finally:
        engine.close()

    # Format OK gives 0.1, but R_compile MUST be 0.0 for stub / wrong signature / syntax error
    assert rewards == pytest.approx([0.1, 0.1, 0.1], abs=1e-6)
    assert all(not b.compiled for b in engine.last_breakdowns)


def test_sparse_vs_shaped_and_dapo_zero_std_group(verifier_url: str) -> None:
    correct = wrap_completion(
        "class Solution:\n"
        "    def twoSum(self, nums: List[int], target: int) -> List[int]:\n"
        "        seen = {}\n"
        "        for i, x in enumerate(nums):\n"
        "            if target - x in seen:\n"
        "                return [seen[target - x], i]\n"
        "            seen[x] = i"
    )
    # Passes cases where answer is near front (e.g. target==9 or nums[0]+nums[1]==target) using a loop, fails others
    partial_loop = wrap_completion(
        "class Solution:\n"
        "    def twoSum(self, nums: List[int], target: int) -> List[int]:\n"
        "        for i in range(len(nums) - 1):\n"
        "            if nums[i] + nums[i + 1] == target:\n"
        "                return [i, i + 1]\n"
        "        return [0, 1]"
    )
    wrong_loop = wrap_completion(
        "class Solution:\n"
        "    def twoSum(self, nums: List[int], target: int) -> List[int]:\n"
        "        for i in range(len(nums)):\n"
        "            if nums[i] == -9999999:\n"
        "                return [i, i]\n"
        "        return [-1, -1]"
    )
    cheat_exit = wrap_completion(
        "import sys\n"
        "class Solution:\n"
        "    def twoSum(self, nums: List[int], target: int) -> List[int]:\n"
        "        sys.exit(0)"
    )
    no_fmt_syntax_err = "```python\nclass Solution:\n    def twoSum(self, nums, target)\n        return []\n```"

    # 1. Verify full pass vs anti-cheat vs partial under both arms
    sparse = CodingDanceRewardEngine(reward_mode="sparse", verifier_url=verifier_url, num_generations=6)
    shaped = CodingDanceRewardEngine(reward_mode="shaped", verifier_url=verifier_url, num_generations=6)
    try:
        # Group of 6 where none pass all cases (2 syntax err, 2 wrong loop, 2 partial loop)
        group = [no_fmt_syntax_err, no_fmt_syntax_err, wrong_loop, wrong_loop, partial_loop, partial_loop]
        r_sparse = sparse.score_batch(
            completions=group,
            problem_id=["0001"] * 6,
            mode=["leetcode"] * 6,
            sig_json=[TWO_SUM_SIG_JSON] * 6,
        )
        r_shaped = shaped.score_batch(
            completions=group,
            problem_id=["0001"] * 6,
            mode=["leetcode"] * 6,
            sig_json=[TWO_SUM_SIG_JSON] * 6,
        )
        assert r_sparse == [0.0] * 6
        assert sparse.last_stats["rlvr/zero_std_group_ratio"] == pytest.approx(1.0)
        assert shaped.last_stats["rlvr/zero_std_group_ratio"] == pytest.approx(0.0)
        assert r_shaped[0] == pytest.approx(0.0)
        assert r_shaped[2] == pytest.approx(0.2, abs=1e-6)
        assert 0.2 < r_shaped[4] < 1.2

        # Full pass + cheat check
        r_s2 = sparse.score_batch(
            completions=[correct, cheat_exit],
            problem_id=["0001", "0001"],
            mode=["leetcode", "leetcode"],
            sig_json=[TWO_SUM_SIG_JSON, TWO_SUM_SIG_JSON],
        )
        r_d2 = shaped.score_batch(
            completions=[correct, cheat_exit],
            problem_id=["0001", "0001"],
            mode=["leetcode", "leetcode"],
            sig_json=[TWO_SUM_SIG_JSON, TWO_SUM_SIG_JSON],
        )
        assert r_s2 == pytest.approx([1.0, 0.0], abs=1e-6)
        assert r_d2 == pytest.approx([1.2, -1.0], abs=1e-6)
        assert shaped.last_breakdowns[1].is_cheat is True
    finally:
        sparse.close()
        shaped.close()
