"""Report exact-title lookup and manually authored paraphrase retrieval separately."""

import asyncio
import json
import os
from pathlib import Path

from step_ai.catalog import Catalog
from step_ai.storage import Store
from step_ai.types import Search

ROOT = Path(__file__).resolve().parents[3]


async def measure(store: Store) -> dict:
    queries = json.loads(Path(__file__).with_name("retrieval.json").read_text())
    holdout = json.loads(Path(__file__).with_name("holdout.json").read_text())
    result = {"catalog": store.catalog.version}
    for locale, i, prefix in (("zh", 1, "/"), ("en", 2, "/en/")):
        for label, cases in [
            ("title", [(doc.label, doc.path) for doc in store.catalog.docs if doc.locale == locale]),
            ("paraphrase", [(row[i], prefix + row[0] + "/") for row in queries]),
            ("holdout", [(row[i], prefix + row[0] + "/") for row in holdout]),
        ]:
            ranks = []
            misses = []
            for query, expected in cases:
                rows = await store.search(Search(query=query, locale=locale, limit=3))
                actual = [r["path"] for r in rows]
                rank = actual.index(expected) + 1 if expected in actual else 0
                if not rank:
                    misses.append({"query": query, "expected": expected, "returned": actual})
                ranks.append(rank)
            result[f"{label}_{locale}"] = {
                "total": len(cases),
                "top1": ranks.count(1),
                "top3": len(cases) - ranks.count(0),
                "misses": misses,
            }
    return result


async def main():
    store = Store(os.environ["TEST_STEP_DATABASE_URL"], Catalog(ROOT))
    await store.start()
    try:
        if not await store.ready():
            raise RuntimeError("Bootstrap the test database for this catalog first")
        print(json.dumps(await measure(store), ensure_ascii=False, indent=2))
    finally:
        await store.close()


if __name__ == "__main__":
    asyncio.run(main())
