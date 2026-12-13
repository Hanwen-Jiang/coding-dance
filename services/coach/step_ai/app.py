"""FastAPI handles internal operations. The browser only talks to the Go API."""

import asyncio
import hmac
from contextlib import asynccontextmanager
from uuid import UUID

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest

from .catalog import Catalog
from .config import Settings
from .evaluate import run
from .model import Provider
from .rpc import start_rpc
from .storage import Store
from .tutor import DB_ERRORS, Tutor
from .types import Evaluation, Search


def create_app(settings: Settings | None = None) -> FastAPI:
    cfg = settings or Settings.from_env()
    catalog = Catalog(cfg.root)
    store = Store(cfg.dsn, catalog)
    evaluating = asyncio.Lock()

    async def evaluate_once(plan):
        if evaluating.locked():
            raise HTTPException(429, "An evaluation is already running on this instance")
        async with evaluating:
            return await run(app.state.tutor, plan)

    @asynccontextmanager
    async def lifespan(app):
        await store.start()
        provider = Provider(cfg)
        tutor = Tutor(store, provider)
        app.state.tutor = tutor
        try:
            if not await store.ready():
                raise RuntimeError("Run 'python -m step_ai bootstrap' for this catalog version")
            server, port = await start_rpc(tutor, cfg)
            app.state.grpc_port = port
            try:
                yield
            finally:
                await server.stop(grace=8)
        finally:
            await provider.close()
            await store.close()

    async def internal(authorization: str = Header(default="")):
        if cfg.token and not hmac.compare_digest(authorization.encode(), ("Bearer " + cfg.token).encode()):
            raise HTTPException(401, "Service identity required")

    app = FastAPI(
        title="CodingDance Step",
        version="1.0",
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    private = [Depends(internal)]

    @app.exception_handler(RequestValidationError)
    async def invalid(request, exc):
        return JSONResponse(status_code=422, content={"detail": "Invalid request"})

    @app.get("/healthz")
    async def health():
        return {"ok": True, "service": "step-ai"}

    @app.get("/readyz")
    async def ready():
        try:
            if await store.ready():
                return {"ready": True, "catalog": catalog.version}
        except DB_ERRORS:
            pass
        raise HTTPException(503, "PostgreSQL index unavailable")

    @app.get("/metrics")
    async def metrics(authorization: str = Header(default="")):
        key = cfg.metrics_token or cfg.token
        if key and not hmac.compare_digest(authorization.encode(), ("Bearer " + key).encode()):
            raise HTTPException(401, "Metrics identity required")
        return Response(generate_latest(), headers={"Content-Type": CONTENT_TYPE_LATEST})

    @app.post("/v1/search", dependencies=private)
    async def search(query: Search):
        rows = await store.search(query)
        return {
            "catalog": catalog.version,
            "matches": [{k: r[k] for k in ("path", "label", "kind", "score")} for r in rows],
        }

    @app.post("/v1/evaluations", dependencies=private)
    async def evaluate(plan: Evaluation):
        try:
            return await evaluate_once(plan)
        except LookupError:
            raise HTTPException(404, "Unknown problem") from None

    @app.post("/v1/evaluations/from-activity", dependencies=private)
    async def evaluate_recent(
        days: int = Query(default=7, ge=1, le=90), limit: int = Query(default=5, ge=1, le=20)
    ):
        priority = await store.priorities(days, limit)
        if not priority:
            raise HTTPException(409, "No failed practice attempts in this window")
        result = await evaluate_once(Evaluation(problem_ids=[row["problem_id"] for row in priority]))
        return {**result, "sample": priority}

    @app.get("/v1/evaluations/{experiment_id}", dependencies=private)
    async def results(experiment_id: UUID):
        result = await store.experiment(experiment_id)
        if not result:
            raise HTTPException(404, "Unknown evaluation")
        return result

    @app.get("/v1/report", dependencies=private)
    async def report(days: int = Query(default=7, ge=1, le=90)):
        return await store.report(days)

    return app
