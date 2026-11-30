"""TASK-1184 W8 F5 — a lost producer is failed even when nobody is reading.

Lab E-20 node2b (lab ``bb00a0b08``): a node died with its text producers. F4's
``fail_if_producer_lost`` runs only in a stream reader's tail, so a generation with
no reader on a surviving pod stayed RUNNING in Valkey forever with 0 attempt rows.

The fix (OD-W7-44): every text pod sweeps a small index of generations that declared
a producer lease, and drives each one whose lease is gone through the SAME Lua CAS;
the ONE winner writes the ``ProducerLost`` attempt row. fakeredis runs the Lua for real.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import fakeredis.aioredis
import pytest
import pytest_asyncio
from hope_obs.inference_attempt import InferenceAttempt
from prometheus_client import REGISTRY

from text.core import inference_attempts
from text.models.requests import GenerateRequest
from text.models.stream import StreamChunk
from text.models.task import TaskStatus
from text.routing.hub import Producer
from text.routing.streaming import run_generation_producer
from text.services import producer_sweep
from text.services.producer_sweep import (
    run_producer_sweep,
    start_producer_sweep,
    stop_producer_sweep,
    sweep_lost_producers,
)
from text.services.task_manager import (
    PRODUCER_LEASE_TTL_MS,
    PRODUCER_LOST_CODE,
    PRODUCER_LOST_ERROR,
    PRODUCER_SWEEP_INTERVAL_S,
    TaskManager,
)

TENANT = "11111111-1111-1111-1111-111111111111"
_INDEX = "text:gen:producers"

_ATTEMPT_ROW: dict[str, Any] = {
    "attempt": 0,
    "started_at": "2026-11-23T10:00:00+00:00",
    "total_ms": 4200,
    "ttft_ms": 310,
    "response_chars": 12,
    "input_tokens": None,
    "output_tokens": None,
    "common": {
        "tenant_id": TENANT,
        "request_id": "req-1",
        "operation": "generate_stream",
        "provider": "lm-studio",
        "model": "m",
        "agent_slug": None,
        "locality": "local",
        "funding_tier": "platform",
        "deployment": "SELF_HOSTED",
        "connection_id": None,
        "endpoint_host": None,
        "tier": 1,
        "candidate_kind": "primary",
        "request_chars": 20,
    },
}


@pytest_asyncio.fixture
async def redis():
    client = fakeredis.aioredis.FakeRedis(decode_responses=True)
    yield client
    await client.aclose()


@pytest.fixture
def rows(monkeypatch: pytest.MonkeyPatch) -> list[InferenceAttempt]:
    captured: list[InferenceAttempt] = []
    monkeypatch.setattr(inference_attempts, "record_attempt", captured.append)
    return captured


async def _running(tm: TaskManager) -> str:
    state = await tm.create_task(provider="lm-studio", model="m")
    await tm.update_task(state.task_id, status=TaskStatus.RUNNING)
    return state.task_id


async def _producer_died(tm: TaskManager, task_id: str) -> None:
    """Declared a lease once, then stopped refreshing it (the node died)."""
    await tm.refresh_producer_lease(task_id, _ATTEMPT_ROW, ttl_ms=100)
    await asyncio.sleep(0.2)


async def _error_frames(redis: Any, task_id: str) -> list[dict]:
    entries = await redis.xrange(f"text:stream:{task_id}", min="-", max="+")
    docs = [json.loads(fields["data"]) for _id, fields in entries]
    return [d for d in docs if d.get("type") == "error"]


def _counted() -> tuple[float, float]:
    """(``producer_lost`` errors, ``failed`` generations) for the test's provider/model."""
    labels = {"provider": "lm-studio", "model": "m"}
    errors = REGISTRY.get_sample_value(
        "text_generation_errors_total", {**labels, "error_type": "producer_lost"}
    )
    failed = REGISTRY.get_sample_value("text_generation_total", {**labels, "status": "failed"})
    return errors or 0.0, failed or 0.0


async def _indexed(redis: Any) -> set[str]:
    return set(await redis.zrange(_INDEX, 0, -1))


class TestTheIndex:
    async def test_declaring_a_lease_indexes_the_generation(self, redis: Any) -> None:
        tm = TaskManager(redis=redis)
        task_id = await _running(tm)
        await tm.refresh_producer_lease(task_id, _ATTEMPT_ROW)
        first = await redis.zscore(_INDEX, task_id)
        await asyncio.sleep(0.01)
        await tm.refresh_producer_lease(task_id, _ATTEMPT_ROW)

        assert await _indexed(redis) == {task_id}
        assert await redis.zscore(_INDEX, task_id) == first, "scored by start, not refresh"

    async def test_a_finished_producer_leaves_the_index(self, redis: Any) -> None:
        tm = TaskManager(redis=redis)
        state = await tm.create_task(provider="lm-studio", model="m")

        class _Provider:
            credential_posture = None

            async def generate_stream(self, request: GenerateRequest) -> Any:
                yield StreamChunk(type="chunk", content="hi")
                yield StreamChunk(type="done", data={"finish_reason": "stop"})

        await run_generation_producer(
            Producer(state.task_id, provider="lm-studio"),
            tm,
            _Provider(),  # type: ignore[arg-type]
            GenerateRequest(
                prompt="p",
                provider="lm-studio",
                model="m",
                stream=True,
                provider_locality={"lm-studio": "local"},
            ),
            provider_name="lm-studio",
            model="m",
            tenant_id=TENANT,
            request_id="req-1",
        )

        assert await _indexed(redis) == set()

    def test_the_sweep_interval_is_the_lease_lifetime(self) -> None:
        assert PRODUCER_SWEEP_INTERVAL_S == PRODUCER_LEASE_TTL_MS / 1000


class TestTheSweepFailsALostProducer:
    async def test_no_reader_still_gets_failed_with_one_row_and_one_frame(
        self, redis: Any, rows: list[InferenceAttempt]
    ) -> None:
        tm = TaskManager(redis=redis)
        task_id = await _running(tm)
        await _producer_died(tm, task_id)

        assert await sweep_lost_producers(tm) == 1

        state = await tm.get_task(task_id)
        assert state is not None
        assert state.status == TaskStatus.FAILED
        assert state.error == PRODUCER_LOST_ERROR
        frames = await _error_frames(redis, task_id)
        assert [f["data"]["code"] for f in frames] == [PRODUCER_LOST_CODE]
        assert len(rows) == 1
        assert rows[0].error_class == "ProducerLost"
        assert rows[0].tenant_id == TENANT
        assert await _indexed(redis) == set()

    async def test_two_racing_sweepers_write_exactly_one_row(
        self, redis: Any, rows: list[InferenceAttempt]
    ) -> None:
        tm_a, tm_b = TaskManager(redis=redis), TaskManager(redis=redis)
        task_ids = [await _running(tm_a) for _ in range(3)]
        for task_id in task_ids:
            await _producer_died(tm_a, task_id)

        before = _counted()
        won = await asyncio.gather(sweep_lost_producers(tm_a), sweep_lost_producers(tm_b))

        assert sum(won) == 3
        assert len(rows) == 3
        assert _counted() == (before[0] + 3, before[1] + 3), "the winner counts, once"
        for task_id in task_ids:
            assert len(await _error_frames(redis, task_id)) == 1


class TestTheSweepLeavesEverythingElseAlone:
    async def test_a_held_lease_is_untouched_and_stays_indexed(
        self, redis: Any, rows: list[InferenceAttempt]
    ) -> None:
        tm = TaskManager(redis=redis)
        task_id = await _running(tm)
        await tm.refresh_producer_lease(task_id, _ATTEMPT_ROW, ttl_ms=10_000)

        assert await sweep_lost_producers(tm) == 0

        state = await tm.get_task(task_id)
        assert state is not None and state.status == TaskStatus.RUNNING
        assert await _indexed(redis) == {task_id}
        assert rows == []

    async def test_a_terminal_task_is_untouched_and_leaves_the_index(
        self, redis: Any, rows: list[InferenceAttempt]
    ) -> None:
        tm = TaskManager(redis=redis)
        task_id = await _running(tm)
        await _producer_died(tm, task_id)
        await tm.update_task(task_id, status=TaskStatus.COMPLETED)

        assert await sweep_lost_producers(tm) == 0

        state = await tm.get_task(task_id)
        assert state is not None and state.status == TaskStatus.COMPLETED
        assert await _error_frames(redis, task_id) == []
        assert await _indexed(redis) == set()
        assert rows == []

    async def test_no_producer_record_is_never_failed(
        self, redis: Any, rows: list[InferenceAttempt]
    ) -> None:
        tm = TaskManager(redis=redis)
        indexed_without_record = await _running(tm)
        await redis.zadd(_INDEX, {indexed_without_record: 1.0})
        pre_lease = await _running(tm)  # an older pod's producer: no lease, no index entry

        assert await sweep_lost_producers(tm) == 0

        for task_id in (indexed_without_record, pre_lease):
            state = await tm.get_task(task_id)
            assert state is not None and state.status == TaskStatus.RUNNING
            assert await _error_frames(redis, task_id) == []
        assert rows == []


class TestTheSweepLoop:
    async def test_a_redis_error_is_logged_and_the_next_sweep_still_runs(
        self,
        redis: Any,
        rows: list[InferenceAttempt],
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        tm = TaskManager(redis=redis)
        task_id = await _running(tm)
        await _producer_died(tm, task_id)

        real = tm.producer_index_ids
        calls = 0

        async def _flaky() -> list[str]:
            nonlocal calls
            calls += 1
            if calls == 1:
                raise ConnectionError("valkey down")
            return await real()

        monkeypatch.setattr(tm, "producer_index_ids", _flaky)
        logged: list[str] = []
        monkeypatch.setattr(
            producer_sweep.logger, "warning", lambda event, **_: logged.append(event)
        )

        loop = asyncio.create_task(run_producer_sweep(tm, interval_s=0.02))
        try:
            for _ in range(200):
                state = await tm.get_task(task_id)
                if state is not None and state.status == TaskStatus.FAILED:
                    break
                await asyncio.sleep(0.01)
        finally:
            loop.cancel()
            await asyncio.gather(loop, return_exceptions=True)

        assert "producer_sweep.failed" in logged
        state = await tm.get_task(task_id)
        assert state is not None and state.status == TaskStatus.FAILED
        assert len(rows) == 1

    async def test_start_and_stop_are_clean(self, redis: Any) -> None:
        tm = TaskManager(redis=redis)
        task = start_producer_sweep(tm)
        await asyncio.sleep(0)
        await stop_producer_sweep(task)
        assert task.done()
        await stop_producer_sweep(None)
