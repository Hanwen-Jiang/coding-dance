"""Run the real Step router and persist only synthetic, aggregateable evaluation rows."""
from __future__ import annotations

import argparse
from collections import Counter
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import uuid

from library import ROOT, catalog, search_curriculum

SCHEMA = """
CREATE TABLE IF NOT EXISTS eval_run (
    id TEXT PRIMARY KEY, started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    target TEXT NOT NULL, git_revision TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS eval_result (
    run_id TEXT NOT NULL REFERENCES eval_run(id), problem_id INTEGER NOT NULL,
    locale TEXT NOT NULL, scene TEXT NOT NULL, attempt INTEGER NOT NULL,
    engine TEXT NOT NULL, duration_ms REAL NOT NULL, failures TEXT NOT NULL,
    reason TEXT, synthetic_answer TEXT,
    PRIMARY KEY (run_id, problem_id, locale, scene, attempt)
);
CREATE INDEX IF NOT EXISTS eval_by_scene ON eval_result(scene, locale, engine);
"""


def evaluate(db: sqlite3.Connection, local_url: str | None, trials: int) -> bool:
    env = {**os.environ, "STEP_EVAL_TRIALS": str(trials), "STEP_EVAL_LOCAL_URL": local_url or ""}
    results = json.loads(subprocess.check_output(["node", "tools/coach/eval.mjs"], cwd=ROOT, env=env))
    if not local_url:
        # Include search relevance in the offline baseline. Titles are unambiguous navigation queries.
        for locale, label, uri in catalog().execute(
            "SELECT locale,label,uri FROM library WHERE kind = 'problem' ORDER BY uri"
        ):
            pid, name = label.split(" ", 1)
            top = search_curriculum(name, locale, 3)
            results.append(dict(
                id=int(pid), locale=locale, scene="retrieval_top3", attempt=1, engine="sqlite_fts5",
                duration_ms=0, failures=[] if uri in {r["url"] for r in top} else ["not_in_top3"],
            ))
    run_id = str(uuid.uuid4())
    revision = subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, text=True).strip()
    if subprocess.run(["git", "diff", "--quiet", "HEAD", "--", "site", "contracts", "tools/coach"], cwd=ROOT).returncode:
        revision += "+working-tree"
    with db:
        db.executescript(SCHEMA)
        db.execute("INSERT INTO eval_run (id, target, git_revision) VALUES (?, ?, ?)",
                   (run_id, "local-preview" if local_url else "offline", revision))
        db.executemany(
            "INSERT INTO eval_result VALUES (?,?,?,?,?,?,?,?,?,?)",
            [(run_id, r["id"], r["locale"], r["scene"], r["attempt"], r["engine"],
              r["duration_ms"], ",".join(r["failures"]), r.get("reason"), r.get("answer")) for r in results],
        )
    print("Step evaluation", run_id, revision)
    for scene, n, ok in db.execute(
        "SELECT scene, count(*),sum(failures='') FROM eval_result WHERE run_id=? GROUP BY scene ORDER BY scene",
        (run_id,),
    ):
        print(f"{scene:18s} {ok:4d}/{n:<4d}")
    print("By engine", dict(Counter(r["engine"] for r in results)))
    failed = [r for r in results if r["failures"]]
    for r in failed[:12]:
        print("check", r["id"], r["locale"], r["scene"], r["failures"], r.get("reason"))
    return not failed


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", type=Path, help="Optional local results database, default is in-memory.")
    parser.add_argument("--local-preview", help="Explicit loopback origin. May call the preview's configured model.")
    parser.add_argument("--trials", type=int, choices=[1, 2, 3], default=1)
    args = parser.parse_args()
    with sqlite3.connect(args.db or ":memory:") as conn:
        conn.execute("PRAGMA foreign_keys=ON")
        success = evaluate(conn, args.local_preview, args.trials)
    raise SystemExit(0 if success else 1)
