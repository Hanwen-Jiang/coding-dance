"""Private gRPC endpoint. Go supplies the session-derived subject and request deadline."""

import hmac
import re
from pathlib import Path

import grpc
from google.protobuf.json_format import MessageToDict
from pydantic import ValidationError

from .config import Settings
from .tutor import DB_ERRORS, Tutor
from .types import History, Request
from .v1 import coach_pb2 as pb
from .v1 import coach_pb2_grpc as rpc


class TutorRPC(rpc.TutorServicer):
    def __init__(self, tutor: Tutor, token: str):
        self.tutor = tutor
        self.token = token

    async def authorize(self, ctx):
        if self.token:
            supplied = dict(ctx.invocation_metadata()).get("authorization", "")
            if not hmac.compare_digest(supplied.encode(), ("Bearer " + self.token).encode()):
                await ctx.abort(grpc.StatusCode.UNAUTHENTICATED, "Service identity required")

    async def Status(self, request, context):
        await self.authorize(context)
        try:
            ready = await self.tutor.store.ready()
        except DB_ERRORS:
            ready = False
        return pb.StatusReply(
            ready=ready,
            model_configured=ready and await self.tutor.provider.available(),
            catalog_version=self.tutor.catalog.version,
        )

    async def Coach(self, request, context):
        await self.authorize(context)
        if not request.user_consented:
            await context.abort(grpc.StatusCode.PERMISSION_DENIED, "Consent required")
        try:
            raw = MessageToDict(request, preserving_proto_field_name=True)
            data = Request.model_validate(raw)
            out = await self.tutor.answer(data)
            return pb.CoachReply(**out.model_dump(exclude_none=True))
        except ValidationError:
            await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "Invalid tutoring input")
        except LookupError:
            await context.abort(grpc.StatusCode.NOT_FOUND, "Unknown problem")
        except DB_ERRORS:
            await context.abort(grpc.StatusCode.UNAVAILABLE, "Tutor temporarily unavailable")

    async def Analyze(self, request, context):
        await self.authorize(context)
        if not request.user_consented:
            await context.abort(grpc.StatusCode.PERMISSION_DENIED, "Consent required")
        try:
            raw = MessageToDict(request, preserving_proto_field_name=True)
            raw.setdefault("submissions", [])
            req = History.model_validate(raw)
            return pb.ReviewReply(**self.tutor.analyze(req))
        except (ValidationError, LookupError):
            await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "Invalid history")

    async def Memory(self, request, context):
        await self.authorize(context)
        if not re.fullmatch(r"[a-f0-9]{64}", request.subject):
            await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "Invalid profile")
        if request.operation == pb.MemoryRequest.ENABLE and not request.user_consented:
            await context.abort(grpc.StatusCode.PERMISSION_DENIED, "Consent required")
        operations = {
            pb.MemoryRequest.READ: "read",
            pb.MemoryRequest.ENABLE: "enable",
            pb.MemoryRequest.ERASE: "erase",
        }
        if request.operation not in operations:
            await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "Unknown action")
        try:
            result = await self.tutor.store.memory(request.subject, operations[request.operation])
            return pb.MemoryReply(**result)
        except DB_ERRORS:
            await context.abort(grpc.StatusCode.UNAVAILABLE, "Profile store unavailable")


async def start_rpc(tutor: Tutor, cfg: Settings):
    server = grpc.aio.server(
        options=[("grpc.max_receive_message_length", 160 * 1024)], maximum_concurrent_rpcs=64
    )
    rpc.add_TutorServicer_to_server(TutorRPC(tutor, cfg.token), server)
    address = f"{cfg.host}:{cfg.grpc_port}"
    if cfg.tls_cert:
        pair = (Path(cfg.tls_key).read_bytes(), Path(cfg.tls_cert).read_bytes())
        bound = server.add_secure_port(address, grpc.ssl_server_credentials([pair]))
    else:
        bound = server.add_insecure_port(address)
    if not bound:
        raise RuntimeError("Cannot bind gRPC listener")
    await server.start()
    return server, bound
