"""TASK-1099 — the evaluation drainer survives Redis losing its consumer group.

Redis runs without persistence, so a restart (or a FLUSHDB) erases the stream AND its consumer
group while the drainer still believes it created one. Every claim and read then failed with
NOGROUP until guardrail itself restarted, and evaluations stopped reaching the gateway.
"""

from __future__ import annotations

import json
from typing import Any

import fakeredis.aioredis
import httpx
import pytest

from guardrail.services.evaluation_outbox import OUTBOX_STREAM, EvaluationDrainer, EvaluationOutbox


def _record(n: int) -> dict[str, Any]:
    return {"evaluationId": f"ev-{n}", "tenantId": "tenant-a", "requestId": "r", "checks": []}


def _drainer(redis: Any, delivered: list[int]) -> EvaluationDrainer:
    def handler(request: httpx.Request) -> httpx.Response:
        rows = json.loads(request.content)["evaluations"]
        delivered.append(len(rows))
        return httpx.Response(200, json={"accepted": len(rows), "duplicates": 0})

    return EvaluationDrainer(
        redis,
        httpx.AsyncClient(transport=httpx.MockTransport(handler)),
        gateway_url="http://gw/api/v1",
        token="t",
        consumer="c",
        batch_max=100,
    )


@pytest.mark.asyncio
async def test_a_flushed_redis_recreates_the_group_and_delivery_resumes() -> None:
    redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
    outbox = EvaluationOutbox(redis, maxlen=1000)
    delivered: list[int] = []
    drainer = _drainer(redis, delivered)

    await outbox.append(_record(1))
    assert await drainer.drain_once() == 1

    await redis.flushall()
    await outbox.append(_record(2))

    # The first pass after the flush finds the group gone and fails (`run()` logs it and backs
    # off); the NEXT pass must recreate the group and deliver — no restart.
    try:
        acked = await drainer.drain_once()
    except Exception:  # noqa: BLE001 — exactly what `run()` absorbs
        acked = 0
    if acked == 0:
        acked = await drainer.drain_once()
    assert acked == 1
    assert await redis.xlen(OUTBOX_STREAM) == 0
