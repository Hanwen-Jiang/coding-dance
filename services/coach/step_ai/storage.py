"""PostgreSQL data boundary. Transactions never span a model or Kafka call."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from pathlib import Path
from uuid import UUID, uuid4

from psycopg import sql
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from psycopg_pool import AsyncConnectionPool

from .catalog import Catalog, Lesson, tokenize, vector
from .types import Reply, Request, Search

POLICY = "step-v2"
SCHEMA = Path(__file__).with_name("schema.sql").read_text()


@dataclass(frozen=True)
class Recall:
    epoch: UUID
    records: list[dict]


class Store:
    def __init__(self, dsn: str, catalog: Catalog):
        self.catalog = catalog
        self.pool = AsyncConnectionPool(
            dsn,
            open=False,
            min_size=1,
            max_size=8,
            timeout=1.5,
            max_waiting=48,
            kwargs={
                "row_factory": dict_row,
                "connect_timeout": 3,
                "application_name": "cd-step",
                "options": "-c statement_timeout=4000 -c idle_in_transaction_session_timeout=6000",
            },
        )

    async def start(self):
        await self.pool.open(wait=True, timeout=7)

    async def close(self):
        await self.pool.close()

    async def bootstrap(self, runtime_role: str = ""):
        """Idempotent migration plus an atomic, revision-addressed index import."""
        rows = await asyncio.to_thread(lambda: list(self.catalog.rows()))
        async with self.pool.connection() as conn:
            await conn.execute("SELECT pg_advisory_xact_lock(hashtext('codingdance.step.catalog'))")
            await conn.execute(SCHEMA)
            if runtime_role:
                # A pre-provisioned role receives data access only. Only bootstrap
                # can write a curriculum revision or change the table definitions.
                role = sql.Identifier(runtime_role)
                for grant in (
                    "GRANT USAGE ON SCHEMA step_ai TO {}",
                    "GRANT SELECT ON step_ai.catalog TO {}",
                    "GRANT SELECT,INSERT,DELETE ON step_ai.generation,step_ai.experiment,step_ai.receipt,step_ai.rejected TO {}",
                    "GRANT SELECT,INSERT ON step_ai.result TO {}",
                    "GRANT SELECT,INSERT,UPDATE,DELETE ON step_ai.preference,step_ai.review,step_ai.activity TO {}",
                ):
                    await conn.execute(sql.SQL(grant).format(role))
            async with conn.cursor() as cur:
                await cur.executemany(
                    """
                    INSERT INTO step_ai.catalog(version,locale,path,kind,label,summary,linked,lexemes,embedding)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,
                      setweight(to_tsvector('simple',%s),'A') || setweight(to_tsvector('simple',%s),'B'),
                      %s::vector)
                    ON CONFLICT(version,locale,path) DO UPDATE
                      SET label=excluded.label, summary=excluded.summary, linked=excluded.linked,
                          lexemes=excluded.lexemes, embedding=excluded.embedding, imported_at=now()
                    """,
                    rows,
                )

    async def ready(self) -> bool:
        async with self.pool.connection() as conn:
            row = await (
                await conn.execute(
                    "SELECT count(*) AS n FROM step_ai.catalog WHERE version=%s", (self.catalog.version,)
                )
            ).fetchone()
        return row["n"] == len(self.catalog.docs)

    async def search(self, s: Search, lesson: Lesson | None = None) -> list[dict]:
        words = tokenize(s.query)
        idf = self.catalog.idf[s.locale]
        words = [w for w in words if w in idf]
        if not words and not lesson:
            return []
        terms = list(dict.fromkeys(words))[:28]
        # Individual Han bigrams are joined with OR. FTS rank and cosine order have different units.
        # Reciprocal rank fusion keeps the two retrieval methods on a comparable scale.
        query = " | ".join(terms) or "nomatches"
        emb = vector(words, lesson.topics if lesson else (), idf)
        async with self.pool.connection() as conn:
            return await (
                await conn.execute(
                    """
              WITH q AS (SELECT to_tsquery('simple',%s) AS terms, %s::vector AS embedding),
              weights AS (SELECT * FROM unnest(%s::text[], %s::float8[]) AS w(term,weight)),
              matches AS (
                SELECT c.path,c.label,c.kind,c.summary,c.linked,
                    c.embedding <=> q.embedding AS distance,
                    CASE WHEN c.lexemes @@ q.terms THEN
                      (SELECT sum(weight) FROM weights WHERE term=ANY(tsvector_to_array(c.lexemes)))
                        + ts_rank_cd(c.lexemes,q.terms,32) ELSE 0 END AS rank,
                    lower(c.label)=lower(%s) AS exact_match,
                    %s::integer = ANY(c.linked) AS related
                FROM step_ai.catalog c CROSS JOIN q
                WHERE c.version=%s AND c.locale=%s AND (%s='all' OR c.kind=%s)
              ), ranked AS (
                SELECT *,
                  row_number() OVER (ORDER BY distance,path) AS vector_pos,
                  row_number() OVER (ORDER BY rank DESC,path) AS text_pos
                FROM matches WHERE rank>0 OR related OR exact_match
              )
              SELECT label,path,summary,kind,related,round((
                1.0/(20+vector_pos)+CASE WHEN rank>0 THEN 2.0/(20+text_pos) ELSE 0 END
              )::numeric,6)::float8 AS score FROM ranked
              ORDER BY exact_match DESC,related DESC,score DESC,path LIMIT %s
              """,
                    (
                        query,
                        emb,
                        terms,
                        [idf[w] for w in terms],
                        s.query.strip(),
                        lesson.id if lesson else 0,
                        self.catalog.version,
                        s.locale,
                        s.kind,
                        s.kind,
                        s.limit,
                    ),
                )
            ).fetchall()

    async def recall(self, subject: str) -> Recall | None:
        if not subject:
            return None
        async with self.pool.connection() as conn:
            rows = await (
                await conn.execute(
                    """
              SELECT p.epoch,r.problem_id,r.requests,r.failed_runs,r.category AS latest_category,r.updated_at
              FROM step_ai.preference p LEFT JOIN step_ai.review r ON r.subject=p.subject
              WHERE p.subject=%s ORDER BY r.updated_at DESC LIMIT 100""",
                    (subject,),
                )
            ).fetchall()
        if not rows:
            return None
        epoch = rows[0]["epoch"]
        records = [
            {
                "problem_id": r["problem_id"],
                "requests": r["requests"],
                "failed_runs": r["failed_runs"],
                "latest_category": r["latest_category"],
                "updated_at": r["updated_at"].isoformat(),
            }
            for r in rows
            if r["problem_id"] is not None
        ]
        return Recall(epoch, records)

    async def memory(self, subject: str, action: str) -> dict:
        if action == "enable":
            async with self.pool.connection() as conn:
                await conn.execute(
                    "INSERT INTO step_ai.preference(subject) VALUES (%s) ON CONFLICT DO NOTHING", (subject,)
                )
        elif action == "erase":
            async with self.pool.connection() as conn:
                await conn.execute("DELETE FROM step_ai.preference WHERE subject=%s", (subject,))
            return {"enabled": False, "records": []}
        elif action != "read":
            raise ValueError("Unknown memory operation")
        result = await self.recall(subject)
        return {"enabled": result is not None, "records": result.records if result else []}

    async def record(
        self,
        req: Request,
        out: Reply,
        recall: Recall | None,
        category: str,
        elapsed: int,
        model: str,
        tokens: int,
    ) -> bool:
        # Deliberately do not log questions, answers, subject keys, code, HTTP headers or trace values.
        async with self.pool.connection() as conn:
            inserted = await (
                await conn.execute(
                    """
              INSERT INTO step_ai.generation(request_id,problem_id,locale,intent,level,engine,model,
                catalog_version,reason,elapsed_ms,tokens,references_used,has_run,has_trace)
              VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
              ON CONFLICT DO NOTHING RETURNING request_id""",
                    (
                        req.request_id,
                        req.problem_id,
                        req.locale,
                        req.intent,
                        req.hint_level,
                        out.engine,
                        model,
                        self.catalog.version,
                        out.fallback_reason,
                        elapsed,
                        tokens,
                        len(out.references),
                        req.run is not None,
                        bool(req.run and req.run.trace),
                    ),
                )
            ).fetchone()
            if not inserted:
                return False
            if recall is not None:
                # The epoch check prevents an in-flight call from reviving erased data, even after re-enabling.
                await conn.execute(
                    """
                  INSERT INTO step_ai.review(subject,problem_id,requests,failed_runs,category)
                    SELECT subject,%s,1,%s,%s FROM step_ai.preference
                    WHERE subject=%s AND epoch=%s FOR KEY SHARE
                  ON CONFLICT(subject,problem_id) DO UPDATE
                    SET requests=step_ai.review.requests+1,
                        failed_runs=step_ai.review.failed_runs+excluded.failed_runs,
                        category=excluded.category, updated_at=now()""",
                    (
                        req.problem_id,
                        int(bool(req.run and req.run.verdict == "failed")),
                        category,
                        req.subject,
                        recall.epoch,
                    ),
                )
        return True

    async def save_experiment(self, rows: list[dict]) -> UUID:
        experiment = uuid4()
        async with self.pool.connection() as conn:
            await conn.execute(
                "INSERT INTO step_ai.experiment(id,version,policy) VALUES (%s,%s,%s)",
                (experiment, self.catalog.version, POLICY),
            )
            async with conn.cursor() as cur:
                await cur.executemany(
                    """
                  INSERT INTO step_ai.result(experiment,problem_id,locale,scene,engine,checks,passed)
                  VALUES(%s,%s,%s,%s,%s,%s,%s)""",
                    [
                        (
                            experiment,
                            r["problem_id"],
                            r["locale"],
                            r["scene"],
                            r["engine"],
                            Jsonb(r["checks"]),
                            all(r["checks"].values()),
                        )
                        for r in rows
                    ],
                )
        return experiment

    async def experiment(self, experiment: UUID) -> dict | None:
        async with self.pool.connection() as conn:
            head = await (
                await conn.execute("SELECT * FROM step_ai.experiment WHERE id=%s", (experiment,))
            ).fetchone()
            if not head:
                return None
            rows = await (
                await conn.execute(
                    """
              SELECT problem_id,locale,scene,engine,checks,passed FROM step_ai.result WHERE experiment=%s
              ORDER BY problem_id, locale, scene""",
                    (experiment,),
                )
            ).fetchall()
        return {**head, "total": len(rows), "passed": sum(r["passed"] for r in rows), "results": rows}

    async def report(self, days: int) -> dict:
        async with self.pool.connection() as conn:
            counts = await (
                await conn.execute(
                    """
              SELECT locale,intent,level,engine,reason,count(*) AS requests,sum(tokens)::bigint AS tokens,
                percentile_disc(0.95) WITHIN GROUP (ORDER BY elapsed_ms) AS p95_ms,
                count(*) FILTER (WHERE has_trace) AS with_trace
              FROM step_ai.generation WHERE created_at>=now()-make_interval(days=>%s)
              GROUP BY locale,intent,level,engine,reason ORDER BY requests DESC, locale,intent,level,engine,reason""",
                    (days,),
                )
            ).fetchall()
            activity = await (
                await conn.execute(
                    """
              SELECT problem_id,outcome,sum(events)::bigint AS events FROM step_ai.activity
              WHERE day>=(now() AT TIME ZONE 'Asia/Shanghai')::date-(%s::integer-1)
              GROUP BY problem_id,outcome ORDER BY events DESC,problem_id,outcome LIMIT 100""",
                    (days,),
                )
            ).fetchall()
        return {"window_days": days, "inference": counts, "practice": activity}

    async def prune(self, days: int):
        async with self.pool.connection() as conn:
            await conn.execute(
                "DELETE FROM step_ai.generation WHERE created_at<now()-make_interval(days=>%s)", (days,)
            )
            await conn.execute(
                "DELETE FROM step_ai.review WHERE updated_at<now()-make_interval(days=>%s)", (days,)
            )
            await conn.execute(
                "DELETE FROM step_ai.experiment WHERE created_at<now()-make_interval(days=>%s)", (days,)
            )
            await conn.execute(
                "DELETE FROM step_ai.activity WHERE day<(now() AT TIME ZONE 'Asia/Shanghai')::date-(%s::integer-1)",
                (days,),
            )
            await conn.execute("DELETE FROM step_ai.receipt WHERE received_at<now()-interval '90 days'")
            await conn.execute("DELETE FROM step_ai.rejected WHERE created_at<now()-interval '90 days'")

    async def priorities(self, days: int, limit: int) -> list[dict]:
        # Prioritize the number of failed saved attempts. Include the denominator for interpretation.
        async with self.pool.connection() as conn:
            return await (
                await conn.execute(
                    """
              SELECT problem_id, sum(events)::bigint AS attempts,
                sum(events) FILTER(WHERE outcome<>'passed')::bigint AS failures
              FROM step_ai.activity
              WHERE day BETWEEN (now() AT TIME ZONE 'Asia/Shanghai')::date-(%s::integer-1)
                  AND (now() AT TIME ZONE 'Asia/Shanghai')::date
              GROUP BY problem_id HAVING sum(events) FILTER(WHERE outcome<>'passed') > 0
              ORDER BY failures DESC, attempts DESC, problem_id LIMIT %s""",
                    (days, limit),
                )
            ).fetchall()
