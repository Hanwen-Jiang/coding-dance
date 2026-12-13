"""Independent Kafka group for evaluation sampling. No student identity in the stream."""

import logging
import ssl
from datetime import datetime
from typing import Literal

from aiokafka import AIOKafkaConsumer, TopicPartition
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from .config import Settings
from .storage import Store

log = logging.getLogger(__name__)


class LearningEvent(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    v: Literal[1]
    event_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{8,64}$")
    kind: Literal["practice.run", "coach.reply"]
    at: datetime
    problem_id: int = Field(ge=0, le=9999)
    scope: str
    outcome: str
    duration_ms: int = Field(ge=0)

    @model_validator(mode="after")
    def check_frame(self):
        if self.at.tzinfo is None:
            raise ValueError("An event must have an explicit time zone")
        if self.kind == "practice.run":
            if (
                self.scope not in ("sample", "custom", "quick", "full")
                or self.outcome not in ("wrong", "runtime", "timeout", "passed")
                or not self.problem_id
            ):
                raise ValueError("Invalid run")
        elif self.problem_id or self.scope not in ("chat", "hint-reveal"):
            raise ValueError("Invalid companion event")
        return self


async def project(store: Store, record) -> str:
    try:
        if not record.value or len(record.value) > 4096:
            raise ValueError("Bad record")
        event = LearningEvent.model_validate_json(record.value)
        if record.key != event.event_id.encode():
            raise ValueError("Unexpected key")
        if event.kind == "coach.reply":
            return "ignored"
        store.catalog.lesson(event.problem_id, "zh")
    except (ValidationError, ValueError, LookupError):
        async with store.pool.connection() as conn:
            await conn.execute(
                """
             INSERT INTO step_ai.rejected(topic,partition_id,record_offset) VALUES (%s,%s,%s)
             ON CONFLICT DO NOTHING""",
                (record.topic, record.partition, record.offset),
            )
        return "rejected"
    async with store.pool.connection() as conn:
        result = await conn.execute(
            """
          WITH seen AS (
            INSERT INTO step_ai.receipt(event_id) VALUES (%s)
            ON CONFLICT DO NOTHING RETURNING event_id
          )
          INSERT INTO step_ai.activity(day,problem_id,outcome,events)
            SELECT (%s::timestamptz AT TIME ZONE 'Asia/Shanghai')::date,%s,%s,1 FROM seen
          ON CONFLICT(day,problem_id,outcome) DO UPDATE SET events=step_ai.activity.events+1""",
            (event.event_id, event.at, event.problem_id, event.outcome),
        )
        return "counted" if result.rowcount else "duplicate"


async def consume(store: Store, cfg: Settings):
    if not cfg.brokers:
        raise ValueError("Set STEP_KAFKA_BROKERS to run the consumer")
    if not await store.ready():
        raise RuntimeError("Run bootstrap before the Kafka consumer")
    client = AIOKafkaConsumer(
        cfg.topic,
        bootstrap_servers=[b.strip() for b in cfg.brokers.split(",")],
        security_protocol="SSL" if cfg.kafka_tls else "PLAINTEXT",
        ssl_context=ssl.create_default_context(cafile=cfg.kafka_ca or None) if cfg.kafka_tls else None,
        group_id=cfg.group,
        enable_auto_commit=False,
        auto_offset_reset="earliest",
        client_id="step-evaluation-sampler",
        max_poll_records=64,
    )
    try:
        await client.start()
        async for record in client:
            result = await project(store, record)
            await client.commit({TopicPartition(record.topic, record.partition): record.offset + 1})
            if result == "rejected":
                log.warning("Invalid learning event at %d/%d", record.partition, record.offset)
    finally:
        await client.stop()
