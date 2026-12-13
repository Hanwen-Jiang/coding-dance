"""On-device bilingual retrieval over the checked-in curriculum. No network access."""
from __future__ import annotations

from functools import lru_cache
import html
import json
from pathlib import Path
import re
import sqlite3
from typing import Any, Literal

ROOT = Path(__file__).resolve().parents[2]
CN = ROOT / "tools/illustrations/data"
EN = ROOT / "site/public/i18n/en"
Locale = Literal["zh", "en"]


def read(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


NAMES = read(ROOT / "contracts/coach/brand.json")
QUESTIONS = read(ROOT / "contracts/coach/questions.json")


def plain(value: str) -> str:
    return " ".join(html.unescape(re.sub(r"<[^>]+>", "", value)).split())


def tokens(text: str) -> list[str]:
    """Split Latin words and index overlapping Han bigrams without a model download."""
    result = []
    for word in re.findall(r"[a-z0-9]+|[\u4e00-\u9fff]+", text.lower()):
        if len(word) > 1 and "\u4e00" <= word[0] <= "\u9fff":
            result.extend(word[i : i + 2] for i in range(len(word) - 1))
        else:
            result.append(word)
    return result


def problem_path(problem_id: int, locale: Locale) -> Path:
    if str(problem_id) not in QUESTIONS or locale not in ("zh", "en"):
        raise ValueError("Select a Hot 100 problem and zh or en.")
    return (EN / "problems" if locale == "en" else CN) / f"{problem_id:04}.json"


def link(path: str, locale: Locale) -> str:
    return ("/en" if locale == "en" else "") + path


def get_hint(problem_id: int, level: Literal[1, 2, 3] = 1, locale: Locale = "zh") -> dict[str, Any]:
    """Read only the selected clue. Level 1 contains a guiding question, no solution."""
    spec = read(problem_path(problem_id, locale))
    if level not in (1, 2, 3):
        raise ValueError("Choose level 1, 2 or 3.")
    if level == 1:
        clue = QUESTIONS[str(problem_id)][locale]
    else:
        items = spec["hints"][: 1 if level == 2 else 3]
        clue = "\n".join(plain(x["t"] + " · " + " ".join(x["body"])) for x in items)
    return dict(id=problem_id, level=level, locale=locale, hint=clue, url=link(f"/p/{problem_id}/", locale))


def read_example(problem_id: int, index: int = 1, mode: Literal["leetcode", "acm"] = "leetcode") -> dict[str, Any]:
    """Read a numbered public example, with exact line breaks in ACM mode."""
    problem_path(problem_id, "zh")
    entries = read(ROOT / "tools/practice/data" / f"{problem_id:04}.json")["examples"]
    if index < 1 or index > len(entries) or mode not in ("acm", "leetcode"):
        raise ValueError("Select an available example (numbered from 1) and a practice mode.")
    example = entries[index - 1]
    return dict(
        problem_id=problem_id, index=index, mode=mode,
        input=example["stdin" if mode == "acm" else "input"],
        expected=example["stdout" if mode == "acm" else "expected"],
    )


@lru_cache(maxsize=1)
def catalog() -> sqlite3.Connection:
    conn = sqlite3.connect(":memory:", check_same_thread=False)
    conn.execute("CREATE VIRTUAL TABLE library USING fts5(title, body, locale UNINDEXED, label UNINDEXED, uri UNINDEXED, kind UNINDEXED)")
    for language, folder in (("zh", CN), ("en", EN)):
        items = []
        for key in QUESTIONS:
            p = read(problem_path(int(key), language))
            label = key + " " + p["name"]
            body = plain(" ".join((p["topic"], p["lede"], QUESTIONS[key][language])))
            items.append((label, body, f"/p/{key}/", "problem"))
        for topic in read(folder / "topics/index.json"):
            items.append((topic["name"], plain(topic["lede"]), "/learn/" + topic["slug"] + "/", "topic"))
        conn.executemany(
            "INSERT INTO library VALUES(?,?,?,?,?,?)",
            [(" ".join(tokens(title)), " ".join(tokens(body)), language, title, link(uri, language), kind)
             for title, body, uri, kind in items],
        )
    conn.commit()
    conn.execute("PRAGMA query_only=ON")
    return conn


def search_curriculum(query: str, locale: Locale = "zh", limit: int = 5) -> list[dict[str, str]]:
    """Search problems and foundation topics in the selected language, returning references only."""
    if locale not in ("zh", "en") or not 1 <= limit <= 10:
        raise ValueError("Choose zh or en and a limit from 1 to 10.")
    terms = list(dict.fromkeys(tokens(query[:160])))[:16]
    if not terms:
        return []
    expr = " OR ".join('"' + word + '"' for word in terms)
    rows = catalog().execute(
        """SELECT label, uri, kind FROM library WHERE library MATCH ? AND locale=?
           ORDER BY bm25(library,9.0,1.0), uri LIMIT ?""",
        (expr, locale, limit),
    )
    return [dict(title=title, url=url, kind=kind) for title, url, kind in rows]
