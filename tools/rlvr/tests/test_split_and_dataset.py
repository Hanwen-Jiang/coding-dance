"""Tests for 70/30 anti-contamination split manifest and built Parquet datasets."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pyarrow.parquet as pq
import pytest

RLVR_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = RLVR_DIR.parents[1]
MANIFEST_PATH = RLVR_DIR / "split_manifest.json"
DATASETS_DIR = Path("/home/hanwen/ml-lab/runs/track2-coding-dance/datasets")


def _sha256_json(obj: object) -> str:
    raw = json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def test_split_manifest_integrity_and_no_leakage() -> None:
    assert MANIFEST_PATH.exists(), "split_manifest.json missing; run build_rlvr_dataset.py first"
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))

    body = {k: v for k, v in manifest.items() if k != "manifest_sha256"}
    assert _sha256_json(body) == manifest["manifest_sha256"]
    assert _sha256_json(manifest["train_ids"]) == manifest["train_ids_sha256"]
    assert _sha256_json(manifest["holdout_ids"]) == manifest["holdout_ids_sha256"]

    counts = manifest["counts"]
    assert counts["total"] == 152
    assert counts["hot_train"] == 70
    assert counts["hot_holdout"] == 30
    assert counts["topic_train"] == 36
    assert counts["topic_holdout"] == 16
    assert counts["train"] == 106
    assert counts["holdout"] == 46

    train_set = set(manifest["train_ids"])
    hold_set = set(manifest["holdout_ids"])
    assert len(train_set) == 106
    assert len(hold_set) == 46
    assert train_set.isdisjoint(hold_set)

    # Verify equivalence clusters never straddle train and holdout
    unit_split = {u["unit_id"]: u["split"] for u in manifest["units"]}
    for eq_name, members in manifest["equivalence_clusters"].items():
        splits = {unit_split[m] for m in members}
        assert len(splits) == 1, f"Equivalence cluster {eq_name} straddles splits: {members}"

    # Verify case file SHA-256 hashes still match repository files
    for u in manifest["units"]:
        cf = REPO_ROOT / u["cases_file"]
        assert cf.exists(), f"Missing cases file {cf}"
        actual_sha = hashlib.sha256(cf.read_bytes()).hexdigest()
        assert actual_sha == u["cases_sha256"], f"Case hash drift on {u['unit_id']}"


def test_built_parquet_datasets_have_zero_holdout_leakage() -> None:
    train_p = DATASETS_DIR / "train.parquet"
    val_p = DATASETS_DIR / "val_holdout.parquet"
    lcb_p = DATASETS_DIR / "lcb_holdout.parquet"
    if not train_p.exists():
        pytest.skip("Parquet datasets not built yet")

    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    train_set = set(manifest["train_ids"])
    hold_set = set(manifest["holdout_ids"])

    train_tbl = pq.read_table(train_p)
    val_tbl = pq.read_table(val_p)
    lcb_tbl = pq.read_table(lcb_p)

    train_pids = set(train_tbl["problem_id"].to_pylist())
    val_pids = set(val_tbl["problem_id"].to_pylist())
    assert train_pids.isdisjoint(hold_set), f"Holdout IDs leaked into train: {train_pids & hold_set}"
    assert val_pids.isdisjoint(train_set), f"Train IDs leaked into holdout: {val_pids & train_set}"
    assert val_pids == hold_set

    assert train_tbl.num_rows >= 1400
    train_types = set(train_tbl["task_type"].to_pylist())
    assert {"A_from_scratch", "B_bug_fix"}.issubset(train_types)

    val_types = set(val_tbl["task_type"].to_pylist())
    assert {"A_from_scratch", "B_bug_fix"}.issubset(val_types)

    assert lcb_tbl.num_rows == 40
    assert all(d >= "2025-01-01" for d in lcb_tbl["contest_date"].to_pylist())
