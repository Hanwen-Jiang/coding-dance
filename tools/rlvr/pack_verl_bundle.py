#!/home/hanwen/ml-lab/.venv-train/bin/python
"""Package self-contained verl cloud RLVR bundle: dist/verl-cloud-bundle.tar.gz."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import tarfile
from pathlib import Path
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq

RLVR_DIR = Path(__file__).resolve().parent
REPO_ROOT = RLVR_DIR.parents[1]
DEFAULT_DATASETS_DIR = Path("/home/hanwen/ml-lab/runs/track2-coding-dance/datasets")
DEFAULT_CD_RUNNER = Path("/home/hanwen/ml-lab/runs/track2-coding-dance/bin/cd-runner")
DEFAULT_OUT_TAR = REPO_ROOT / "dist" / "verl-cloud-bundle.tar.gz"


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fp:
        for chunk in iter(lambda: fp.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _sha256_json(obj: Any) -> str:
    raw = json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def convert_parquet_for_verl(src: Path, dst: Path, split_tag: str) -> int:
    tbl = pq.read_table(src)
    rows = tbl.to_pylist()
    out_rows: list[dict[str, Any]] = []
    for r in rows:
        gt_payload = json.dumps(
            {
                "problem_id": str(r["problem_id"]),
                "mode": str(r.get("mode", "leetcode")),
                "sig_json": str(r.get("sig_json", "")),
                "cases_json": str(r.get("cases_json", "")),
            },
            ensure_ascii=False,
        )
        out_rows.append(
            {
                **r,
                "data_source": str(r.get("source", f"coding_dance_{split_tag}")),
                "reward_model": {"style": "rule", "ground_truth": gt_payload},
                "extra_info": {
                    "item_id": str(r["item_id"]),
                    "problem_id": str(r["problem_id"]),
                    "task_type": str(r.get("task_type", "")),
                    "split": split_tag,
                },
            }
        )
    dst.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(pa.Table.from_pylist(out_rows), dst)
    return len(out_rows)


RUN_CLOUD_SH = """#!/usr/bin/env bash
set -euo pipefail

BUNDLE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${BUNDLE_DIR}"

MODEL_PATH="${MODEL_PATH:-Qwen/Qwen2.5-Coder-7B-Instruct}"
MAX_HOURS="${MAX_HOURS:-9}"
VERIFIER_ADDR="${VERIFIER_ADDR:-127.0.0.1:18090}"
VERIFIER_WORKERS="${VERIFIER_WORKERS:-16}"
LOG_DIR="${BUNDLE_DIR}/logs"
mkdir -p "${LOG_DIR}"

echo "[cloud-rlvr] Verifying bundle checksums..."
sha256sum -c SHA256SUMS >/dev/null

echo "[cloud-rlvr] Starting cd-runner batch verifier on ${VERIFIER_ADDR} (workers=${VERIFIER_WORKERS})..."
./bin/cd-runner \\
  --batch-addr "${VERIFIER_ADDR}" \\
  --batch-workers "${VERIFIER_WORKERS}" \\
  --batch-cases-dir "${BUNDLE_DIR}/tools/illustrations/cases" \\
  --batch-sandbox-dir "${BUNDLE_DIR}/tools/runner/sandbox" \\
  --batch-illustrations-dir "${BUNDLE_DIR}/tools/illustrations" \\
  --batch-case-ms 2000 \\
  --batch-total-ms 6000 \\
  --batch-memory-mb 512 \\
  >"${LOG_DIR}/cd-runner.log" 2>&1 &
RUNNER_PID=$!

cleanup() {
  local rc=$?
  echo "[cloud-rlvr] Cleaning up cd-runner (pid=${RUNNER_PID})..."
  kill "${RUNNER_PID}" 2>/dev/null || true
  wait "${RUNNER_PID}" 2>/dev/null || true
  if [[ "${AUTODL_SHUTDOWN_ON_EXIT:-0}" == "1" ]] && command -v shutdown >/dev/null 2>&1; then
    echo "[cloud-rlvr] AUTODL_SHUTDOWN_ON_EXIT=1 set; powering off host in 1 minute to prevent overrun."
    shutdown -h +1 || true
  fi
  exit "${rc}"
}
trap cleanup EXIT

for _ in $(seq 1 60); do
  if curl -sf "http://${VERIFIER_ADDR}/healthz" >/dev/null 2>&1; then
    echo "[cloud-rlvr] Verifier healthy: $(curl -s "http://${VERIFIER_ADDR}/healthz")"
    break
  fi
  sleep 0.5
done
curl -sf "http://${VERIFIER_ADDR}/healthz" >/dev/null

export CD_VERIFIER_URL="http://${VERIFIER_ADDR}/v1/batch-verify"
export CD_REWARD_MODE="${CD_REWARD_MODE:-shaped}"
export CD_NUM_GENERATIONS="${CD_NUM_GENERATIONS:-8}"
export PYTHONPATH="${BUNDLE_DIR}:${PYTHONPATH:-}"

echo "[cloud-rlvr] Launching verl GRPO (${MODEL_PATH}, timeout=${MAX_HOURS}h)..."
timeout --signal=SIGTERM "${MAX_HOURS}h" \\
  python3 -m verl.trainer.main_ppo \\
  --config-path "${BUNDLE_DIR}/verl_config" \\
  --config-name grpo_qwen25_coder_7b \\
  "actor_rollout_ref.model.path=${MODEL_PATH}" \\
  "$@"
"""


def main() -> int:
    parser = argparse.ArgumentParser(description="Build dist/verl-cloud-bundle.tar.gz")
    parser.add_argument("--datasets-dir", type=Path, default=DEFAULT_DATASETS_DIR)
    parser.add_argument("--cd-runner", type=Path, default=DEFAULT_CD_RUNNER)
    parser.add_argument("--out-tar", type=Path, default=DEFAULT_OUT_TAR)
    args = parser.parse_args()

    manifest_path = RLVR_DIR / "split_manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    body = {k: v for k, v in manifest.items() if k != "manifest_sha256"}
    assert _sha256_json(body) == manifest["manifest_sha256"], "split_manifest.json integrity check failed"

    train_src = args.datasets_dir / "train.parquet"
    val_src = args.datasets_dir / "val_holdout.parquet"
    assert train_src.exists() and val_src.exists(), "Run build_rlvr_dataset.py before packing"

    # Anti-leakage verification before packing
    hold_set = set(manifest["holdout_ids"])
    train_set = set(manifest["train_ids"])
    assert set(pq.read_table(train_src)["problem_id"].to_pylist()).isdisjoint(hold_set)
    assert set(pq.read_table(val_src)["problem_id"].to_pylist()).isdisjoint(train_set)

    if not args.cd_runner.exists():
        args.cd_runner.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(
            [
                "go",
                "build",
                "-trimpath",
                "-ldflags=-s -w",
                "-o",
                str(args.cd_runner),
                "./cmd/cd-runner",
            ],
            cwd=str(REPO_ROOT),
            env={**os.environ, "CGO_ENABLED": "0", "GOOS": "linux", "GOARCH": "amd64"},
            check=True,
        )

    stage_root = Path(f"/tmp/cd-verl-stage-{os.getpid()}")
    if stage_root.exists():
        shutil.rmtree(stage_root)
    bundle_dir = stage_root / "verl-cloud-bundle"
    bundle_dir.mkdir(parents=True, exist_ok=True)

    try:
        # 1. Data & manifest
        n_train = convert_parquet_for_verl(train_src, bundle_dir / "data" / "train.parquet", "train")
        n_val = convert_parquet_for_verl(val_src, bundle_dir / "data" / "val.parquet", "val")
        shutil.copy2(manifest_path, bundle_dir / "split_manifest.json")

        # 2. Static cd-runner + sandbox + judge + cases
        (bundle_dir / "bin").mkdir(parents=True, exist_ok=True)
        runner_dst = bundle_dir / "bin" / "cd-runner"
        shutil.copy2(args.cd_runner, runner_dst)
        runner_dst.chmod(0o755)

        shutil.copytree(REPO_ROOT / "tools" / "runner" / "sandbox", bundle_dir / "tools" / "runner" / "sandbox")
        shutil.copytree(REPO_ROOT / "tools" / "illustrations" / "judge", bundle_dir / "tools" / "illustrations" / "judge")
        shutil.copytree(REPO_ROOT / "tools" / "illustrations" / "cases", bundle_dir / "tools" / "illustrations" / "cases")
        shutil.copy2(
            REPO_ROOT / "tools" / "illustrations" / "pytest_prelude.py",
            bundle_dir / "tools" / "illustrations" / "pytest_prelude.py",
        )

        # 3. Reward & verl configs
        shutil.copy2(RLVR_DIR / "rewards.py", bundle_dir / "rewards.py")
        (bundle_dir / "verl_config").mkdir(parents=True, exist_ok=True)
        shutil.copy2(
            RLVR_DIR / "verl_config" / "grpo_qwen25_coder_7b.yaml",
            bundle_dir / "verl_config" / "grpo_qwen25_coder_7b.yaml",
        )
        shutil.copy2(
            RLVR_DIR / "verl_config" / "coding_dance_reward.py",
            bundle_dir / "verl_config" / "coding_dance_reward.py",
        )

        # 4. Cloud launcher script
        launcher = bundle_dir / "run_cloud_a800.sh"
        launcher.write_text(RUN_CLOUD_SH, encoding="utf-8")
        launcher.chmod(0o755)

        # 5. SHA256SUMS manifest
        sum_lines: list[str] = []
        for p in sorted(bundle_dir.rglob("*")):
            if p.is_file():
                rel = p.relative_to(bundle_dir)
                sum_lines.append(f"{_sha256_file(p)}  {rel.as_posix()}")
        (bundle_dir / "SHA256SUMS").write_text("\n".join(sum_lines) + "\n", encoding="utf-8")

        args.out_tar.parent.mkdir(parents=True, exist_ok=True)
        tmp_tar = stage_root / "verl-cloud-bundle.tar.gz"
        with tarfile.open(tmp_tar, "w:gz") as tf:
            tf.add(bundle_dir, arcname="verl-cloud-bundle")
        shutil.copy2(tmp_tar, args.out_tar)

        info = {
            "bundle_path": str(args.out_tar),
            "size_bytes": args.out_tar.stat().st_size,
            "sha256": _sha256_file(args.out_tar),
            "train_rows": n_train,
            "val_rows": n_val,
            "manifest_sha256": manifest["manifest_sha256"],
            "file_count": len(sum_lines),
        }
        print(json.dumps(info, indent=2))
    finally:
        shutil.rmtree(stage_root, ignore_errors=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
