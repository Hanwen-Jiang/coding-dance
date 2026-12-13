"""Build the authoritative lesson catalog from the public, versioned resources.

The fixed-size vector uses local signed feature hashing and curated topic membership.
This is reproducible offline and makes no calls to an embedding provider.
"""

import hashlib
import html
import json
import math
import re
from collections import Counter
from dataclasses import asdict, dataclass
from pathlib import Path

from .types import Reference

FEATURE_VERSION = "han2-word-related-v3"
STOP_WORDS = frozenset(
    [
        "the",
        "is",
        "a",
        "an",
        "in",
        "on",
        "and",
        "of",
        "at",
        "it",
        "or",
        "by",
        "from",
        "with",
        "how",
        "which",
        "do",
        "does",
        "has",
        "for",
        "i",
        "can",
        "to",
        "are",
        "your",
        "you",
        "this",
        "that",
        "what",
        "as",
        "if",
    ]
)
# Secondary reading links reviewed against the solution notes. Several problem
# topics (e.g. matrices, greedy) have no dedicated chapter. Don't guess one.
EXTRA_READING = {
    "hash-table": {138, 146},
    "linked-list": {138, 146},
    "two-pointers": {31, 189, 5},
    "stack-queue": {32},
    "dp-basics": {5, 32, 118, 121},
    "binary-search": {240},
}
# Expand abbreviations and equivalent technical terms across all documents and queries.
CONCEPTS = [
    (r"\blru\b", "least recently used eviction 淘汰 缓存"),
    (r"target\s*[-−]\s*\w+|补数|\bcomplement\b", "complement 补数"),
    (r"层序|按层|逐层|level.by.level|level order", "层序 按层 level traversal"),
    (r"快慢(?:两个)?指针|slow and fast|fast and slow", "快慢指针 fast slow pointers"),
    (r"\b(?:one|1)\b", "one 1"),
    (r"\b(?:two|2)\b", "two 2"),
]
DIMENSIONS = 384
TOPIC_SLOTS = 32


def load(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def clean(text: str) -> str:
    return " ".join(html.unescape(re.sub(r"<[^>]+>", "", text)).split())


def tokenize(text: str) -> list[str]:
    terms = []
    raw = text.lower()
    extra = " ".join(expansion for pattern, expansion in CONCEPTS if re.search(pattern, raw))
    for token in re.findall(r"[a-z0-9]+|[\u4e00-\u9fff]+", raw + " " + extra):
        if token in STOP_WORDS:
            continue
        if len(token) > 1 and token[0] >= "\u4e00":
            terms.extend(token[i : i + 2] for i in range(len(token) - 1))
        else:
            terms.append(token[:48])
    return terms


def vector(tokens: list[str], links: tuple[int, ...] = (), weights: dict[str, float] | None = None) -> str:
    weights = weights or {}
    values = [0.0] * DIMENSIONS
    for term, count in Counter(tokens).items():
        key = int.from_bytes(hashlib.blake2s(term.encode(), digest_size=4).digest(), "big")
        values[(key >> 1) % (DIMENSIONS - TOPIC_SLOTS)] += (
            (1 if key & 1 else -1) * (1 + math.log(count)) * weights.get(term, 1.0)
        )
    for i in links:
        values[DIMENSIONS - TOPIC_SLOTS + i] = 4.0
    return "[" + ",".join(f"{v:.6g}" for v in values) + "]"


@dataclass(frozen=True)
class Lesson:
    id: int
    locale: str
    title: str
    topic: str
    first: str
    hints: tuple[str, ...]
    points: tuple[str, ...]
    intro: str
    acm: str
    example: str
    path: str
    topics: tuple[int, ...]

    def material(self, level: str, mode: str) -> dict:
        if level == "L1":
            return {"first_question": self.first}
        info = {"topic": self.topic, "clues": self.hints[: 1 if level == "L2" else 3]}
        if level == "L4":
            info.update(reference_approach=self.intro, reference_notes=self.points[:4])
        if mode == "acm":
            info.update(io=self.acm, example_output=self.example)
        return info


@dataclass(frozen=True)
class Document:
    locale: str
    path: str
    kind: str
    label: str
    summary: str
    keywords: str
    linked: tuple[int, ...]
    topics: tuple[int, ...]


class Catalog:
    def __init__(self, root: Path):
        cn = root / "tools/illustrations/data"
        en = root / "site/public/i18n/en"
        questions = load(root / "contracts/coach/questions.json")
        self.names = load(root / "contracts/coach/brand.json")
        self.lessons: dict[tuple[int, str], Lesson] = {}
        self.docs: list[Document] = []
        terms = load(Path(__file__).with_name("terminology.json"))
        self.examples: dict[int, dict] = {}
        for locale in ("zh", "en"):
            prefix = "/en" if locale == "en" else ""
            topics = load((en if locale == "en" else cn) / "topics/index.json")
            if len(topics) > TOPIC_SLOTS:
                raise ValueError("Increase the number of topic slots and reindex")
            if {t["slug"] for t in topics} != set(terms):
                raise ValueError("Update the bilingual glossary for the current topic list")
            for i, t in enumerate(topics):
                slug = t["slug"]
                topic = load((en if locale == "en" else cn) / "topics" / (slug + ".json"))
                headings = [clean(part["t"]) for part in topic["sections"]]
                t["related"] = sorted(set(t["related"]) | EXTRA_READING.get(slug, set()))
                self.docs.append(
                    Document(
                        locale,
                        prefix + "/learn/" + t["slug"] + "/",
                        "topic",
                        t["name"],
                        clean(t["lede"]),
                        " ".join([terms[slug][int(locale == "en")], *headings]),
                        tuple(t["related"]),
                        (i,),
                    )
                )
            for key, pair in sorted(questions.items(), key=lambda kv: int(kv[0])):
                pid = int(key)
                spec = load((en / "problems" if locale == "en" else cn) / f"{pid:04}.json")
                practice = load(root / "tools/practice/data" / f"{pid:04}.json")
                if practice["id"] != pid or spec["id"] != pid:
                    raise ValueError("Mismatched problem resources")
                acm = practice["acm"]
                if locale == "zh":
                    self.examples[pid] = {
                        "cases": practice["cases"],
                        "code": spec["codes"][0]["code"],
                    }
                headings = [clean(x["t"]) for x in spec["hints"] + spec["points"]]
                headings += [clean(spec.get("h1", "")), pair[locale]]
                if locale == "zh":
                    headings.append(clean(acm["description"]))
                io = acm["input"] + "\n" + acm["output"]
                if locale == "en":
                    io = (
                        "Read one case from stdin. Match the line breaks in the example. Input:\n"
                        + acm["examples"][0]["input"]
                    )
                lesson = Lesson(
                    pid,
                    locale,
                    spec["name"],
                    spec["topic"],
                    pair[locale],
                    tuple(clean(h["t"] + " · " + " ".join(h["body"])) for h in spec["hints"]),
                    tuple(clean(p["t"] + " · " + p["body"]) for p in spec["points"]),
                    clean(spec["lede"]),
                    io[:1000],
                    acm["examples"][0]["output"][:300],
                    prefix + f"/p/{pid}/",
                    tuple(i for i, t in enumerate(topics) if pid in t["related"]),
                )
                self.lessons[pid, locale] = lesson
                self.docs.append(
                    Document(
                        locale,
                        lesson.path,
                        "problem",
                        lesson.title,
                        lesson.topic + " · " + lesson.intro,
                        " ".join(headings),
                        (pid,),
                        lesson.topics,
                    )
                )
        self.tokens = [(tokenize(d.label), tokenize(d.summary) + tokenize(d.keywords)) for d in self.docs]
        self.idf: dict[str, dict[str, float]] = {}
        for lang in ("zh", "en"):
            freq = Counter()
            n = 0
            for doc, (title, detail) in zip(self.docs, self.tokens, strict=True):
                if doc.locale == lang:
                    n += 1
                    freq.update(set(title + detail))
            self.idf[lang] = {term: math.log((n + 1) / (count + 0.5)) for term, count in freq.items()}
        digest = hashlib.sha256()
        for item in [
            FEATURE_VERSION,
            self.names,
            *map(asdict, self.docs),
            *map(asdict, self.lessons.values()),
            self.examples,
        ]:
            digest.update(json.dumps(item, sort_keys=True, ensure_ascii=False).encode())
        self.version = digest.hexdigest()[:20]

    def lesson(self, pid: int, locale: str) -> Lesson:
        if (pid, locale) not in self.lessons:
            raise LookupError("Unknown curriculum problem")
        return self.lessons[pid, locale]

    def rows(self):
        for doc, (title, detail) in zip(self.docs, self.tokens, strict=True):
            yield (
                self.version,
                doc.locale,
                doc.path,
                doc.kind,
                doc.label,
                doc.summary,
                list(doc.linked),
                " ".join(title),
                " ".join(detail),
                vector(title * 3 + detail, doc.topics, self.idf[doc.locale]),
            )

    def linked(self, lesson: Lesson) -> list[Reference]:
        return [
            Reference(label=d.label, path=d.path)
            for d in self.docs
            if d.kind == "topic" and d.locale == lesson.locale and lesson.id in d.linked
        ]
