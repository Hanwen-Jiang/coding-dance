"""Small reproducible local gRPC baseline, with no model and only synthetic inputs."""

import asyncio
import json
import math
import os
from time import perf_counter
from uuid import uuid4

import grpc

from step_ai.app import create_app
from step_ai.config import Settings
from step_ai.v1 import coach_pb2 as pb
from step_ai.v1 import coach_pb2_grpc as rpc


async def main():
    # Construct settings explicitly. An existing deployment or provider cannot be selected.
    cfg = Settings(dsn=os.environ["TEST_STEP_DATABASE_URL"], grpc_port=0)
    app = create_app(cfg)
    async with (
        app.router.lifespan_context(app),
        grpc.aio.insecure_channel(f"127.0.0.1:{app.state.grpc_port}") as channel,
    ):
        client = rpc.TutorStub(channel)
        state = await client.Status(pb.StatusRequest(), timeout=3)
        assert state.ready and not state.model_configured
        ids = sorted(app.state.tutor.catalog.examples)
        slots = asyncio.Semaphore(8)
        captured = []

        async def sample(pid, locale):
            request = pb.CoachRequest(
                request_id=uuid4().hex,
                problem_id=pid,
                language="python",
                locale=locale,
                hint_level="L2",
                intent="hint",
                user_consented=True,
            )
            async with slots:
                start = perf_counter()
                reply = await client.Coach(request, timeout=4)
                elapsed = (perf_counter() - start) * 1000
                assert reply.source == "step_rules" and reply.request_id == request.request_id
                captured.append(request.request_id)
                return elapsed, len(reply.references)

        await asyncio.gather(*(sample(pid, "zh") for pid in ids[:8]))
        start = perf_counter()
        data = await asyncio.gather(*(sample(pid, loc) for pid in ids for loc in ("zh", "en")))
        total = perf_counter() - start
        async with app.state.tutor.store.pool.connection() as conn:
            row = await (
                await conn.execute(
                    "SELECT count(*) n FROM step_ai.generation WHERE request_id=ANY(%s)", (captured,)
                )
            ).fetchone()
            assert row["n"] == len(captured) == len(data) + 8
        times = sorted(row[0] for row in data)
        print(
            json.dumps(
                {
                    "mode": "local_grpc_rules_with_postgres",
                    "catalog": state.catalog_version,
                    "concurrency": 8,
                    "warmup": 8,
                    "completed": len(data),
                    "elapsed_seconds": round(total, 3),
                    "p50_ms": round(times[math.ceil(0.5 * len(times)) - 1], 2),
                    "p95_ms": round(times[math.ceil(0.95 * len(times)) - 1], 2),
                    "p99_ms": round(times[math.ceil(0.99 * len(times)) - 1], 2),
                    "replies_with_related_topic": sum(bool(row[1]) for row in data),
                },
                indent=2,
            )
        )


if __name__ == "__main__":
    asyncio.run(main())
