"""TASK-1184 W8 F4 — a tail must not outlive a producer that died.

Lab E-20 ('text' run): the `hope-text` pod that owned a streaming generation was
force-deleted mid-flight. The client, reading through another pod's cross-process
tail (`api/endpoints/stream.py::_replay_then_tail`), held an idle connection for 14+
minutes: the task stayed RUNNING forever (nobody was left to write its terminal
status), so the tail's two-step terminal check never fired, and heartbeats kept the
socket alive until `maxGenerationSeconds`.

The fix is a producer LIVENESS LEASE in Redis, refreshed on a timer (never on token
cadence), plus an atomic compare-and-set a tail runs when the stream is idle: lease
gone + task still RUNNING ⇒ FAILED `producer_lost`, one terminal `error` frame, one
`error` attempt row. These tests use fakeredis, which runs the Lua for real.
"""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any

import fakeredis.aioredis
import pytest
import pytest_asyncio
from hope_obs.inference_attempt import InferenceAttempt

from text.api.endpoints.stream import _replay_then_tail
from text.core import inference_attempts
from text.models.requests import GenerateRequest
from text.models.stream import StreamChunk
from text.models.task import TaskStatus
from text.routing import streaming
from text.routing.hub import GenerationEvent, GenerationPolicy, Producer
from text.routing.streaming import run_generation_producer
from text.services.task_manager import PRODUCER_LOST_CODE, PRODUCER_LOST_ERROR, TaskManager

TENANT = "11111111-1111-1111-1111-111111111111"

#: A snapshot as `AttemptMeter.snapshot()` produces it: ids and counts, never text.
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


def _chunk(seq: int, content: str) -> GenerationEvent:
    return GenerationEvent(
        seq=seq,
        event="chunk",
        payload=StreamChunk(type="chunk", content=content).model_dump_json(),
    )


async def _running_generation(tm: TaskManager, *, deltas: int = 2) -> str:
    """A RUNNING task with `deltas` durable deltas and no terminal frame."""
    state = await tm.create_task(provider="lm-studio", model="m")
    await tm.update_task(state.task_id, status=TaskStatus.RUNNING)
    if deltas:
        await tm.append_batch(state.task_id, [_chunk(i, f"t{i}") for i in range(1, deltas + 1)])
    return state.task_id


async def _producer_died(tm: TaskManager, task_id: str) -> None:
    """A producer that refreshed its lease once, then stopped (the pod was killed)."""
    await tm.refresh_producer_lease(task_id, _ATTEMPT_ROW, ttl_ms=100)
    await asyncio.sleep(0.2)


async def _tail(tm: TaskManager, task_id: str, after_seq: int = 0, **policy: Any) -> list[dict]:
    frames = _replay_then_tail(tm, task_id, after_seq, GenerationPolicy(**policy))
    return await asyncio.wait_for(_collect(frames), timeout=10)


async def _collect(frames: Any) -> list[dict]:
    return [frame async for frame in frames]


async def _error_entries(redis: Any, task_id: str) -> int:
    entries = await redis.xrange(f"text:stream:{task_id}", min="-", max="+")
    return sum(1 for _id, fields in entries if json.loads(fields["data"]).get("type") == "error")


class TestALostProducerEndsTheTail:
    async def test_the_tail_gets_an_error_frame_and_the_task_is_failed(
        self, redis: Any, rows: list[InferenceAttempt]
    ) -> None:
        tm = TaskManager(redis=redis)
        task_id = await _running_generation(tm)
        await _producer_died(tm, task_id)

        started = time.monotonic()
        frames = await _tail(tm, task_id)
        elapsed = time.monotonic() - started

        assert [f["event"] for f in frames] == ["chunk", "chunk", "error"]
        assert frames[-1]["id"] == f"{task_id}:3", "the error frame takes the next seq"
        data = json.loads(frames[-1]["data"])["data"]
        assert data["code"] == PRODUCER_LOST_CODE
        assert data["retryable"] is True
        assert elapsed < 5, "bounded by the lease and one tail block, not the deadline"

        state = await tm.get_task(task_id)
        assert state is not None
        assert state.status == TaskStatus.FAILED
        assert state.error == PRODUCER_LOST_ERROR
        assert state.completed_at is not None

        assert len(rows) == 1, "the lost attempt is closed exactly once"
        assert rows[0].status == "error"
        assert rows[0].error_class == "ProducerLost"
        assert rows[0].tenant_id == TENANT
        assert rows[0].total_ms == 4200

    async def test_a_resume_after_producer_lost_gets_the_error_frame(
        self, redis: Any, rows: list[InferenceAttempt]
    ) -> None:
        tm = TaskManager(redis=redis)
        task_id = await _running_generation(tm)
        await _producer_died(tm, task_id)
        await _tail(tm, task_id)

        resumed = await _tail(tm, task_id, after_seq=2)
        assert [(f["event"], f["id"]) for f in resumed] == [("error", f"{task_id}:3")]

        replayed = await _tail(tm, task_id)
        assert [f["event"] for f in replayed] == ["chunk", "chunk", "error"]
        assert await _error_entries(redis, task_id) == 1
        assert len(rows) == 1

    async def test_two_tails_make_exactly_one_failed_transition_and_one_error_frame(
        self, redis: Any, rows: list[InferenceAttempt]
    ) -> None:
        tm_a, tm_b = TaskManager(redis=redis), TaskManager(redis=redis)
        task_id = await _running_generation(tm_a)
        await _producer_died(tm_a, task_id)

        frames_a, frames_b = await asyncio.gather(_tail(tm_a, task_id), _tail(tm_b, task_id))

        assert [f["event"] for f in frames_a] == ["chunk", "chunk", "error"]
        assert [f["event"] for f in frames_b] == ["chunk", "chunk", "error"]
        assert frames_a[-1]["id"] == frames_b[-1]["id"]
        assert await _error_entries(redis, task_id) == 1
        assert len(rows) == 1

    async def test_the_cas_is_won_once(self, redis: Any, rows: list[InferenceAttempt]) -> None:
        tm = TaskManager(redis=redis)
        task_id = await _running_generation(tm)
        await _producer_died(tm, task_id)

        results = await asyncio.gather(*(tm.fail_if_producer_lost(task_id) for _ in range(5)))
        assert sum(1 for r in results if r is not None) == 1
        assert await _error_entries(redis, task_id) == 1


class TestALiveProducerIsNeverFailed:
    async def test_a_held_lease_is_not_failed(self, redis: Any) -> None:
        tm = TaskManager(redis=redis)
        task_id = await _running_generation(tm)
        await tm.refresh_producer_lease(task_id, _ATTEMPT_ROW, ttl_ms=10_000)

        assert await tm.fail_if_producer_lost(task_id) is None
        state = await tm.get_task(task_id)
        assert state is not None and state.status == TaskStatus.RUNNING

    async def test_a_finished_task_is_not_failed(self, redis: Any) -> None:
        tm = TaskManager(redis=redis)
        task_id = await _running_generation(tm)
        await _producer_died(tm, task_id)
        await tm.update_task(task_id, status=TaskStatus.COMPLETED)

        assert await tm.fail_if_producer_lost(task_id) is None
        state = await tm.get_task(task_id)
        assert state is not None and state.status == TaskStatus.COMPLETED

    async def test_a_producer_that_never_declared_a_lease_is_not_failed(self, redis: Any) -> None:
        """Rolling-deploy safety: a pre-lease producer on an old pod writes no record."""
        tm = TaskManager(redis=redis)
        task_id = await _running_generation(tm)

        assert await tm.fail_if_producer_lost(task_id) is None
        state = await tm.get_task(task_id)
        assert state is not None and state.status == TaskStatus.RUNNING

    async def test_a_slow_llm_silent_for_longer_than_the_lease_keeps_it(
        self, redis: Any, rows: list[InferenceAttempt], monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The lease rides a timer, not token cadence: silence is not death."""
        monkeypatch.setattr(streaming, "PRODUCER_LEASE_TTL_MS", 150)
        monkeypatch.setattr(streaming, "PRODUCER_LEASE_REFRESH_S", 0.03)
        tm = TaskManager(redis=redis)
        state = await tm.create_task(provider="lm-studio", model="m")
        task_id = state.task_id
        first_token, release = asyncio.Event(), asyncio.Event()

        class _SlowProvider:
            credential_posture = None

            async def generate_stream(self, request: GenerateRequest) -> Any:
                yield StreamChunk(type="chunk", content="first")
                first_token.set()
                await release.wait()
                yield StreamChunk(type="chunk", content=" second")
                yield StreamChunk(type="done", data={"finish_reason": "stop"})

        producer_task = asyncio.create_task(
            run_generation_producer(
                Producer(task_id, provider="lm-studio"),
                tm,
                _SlowProvider(),  # type: ignore[arg-type]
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
        )
        await asyncio.wait_for(first_token.wait(), timeout=5)

        # Silent for ~8 lease lifetimes; a tail polls through it and must stay quiet.
        frames = await _tail(tm, task_id, max_generation_seconds=1.2)
        assert "error" not in [f["event"] for f in frames]
        assert await tm.fail_if_producer_lost(task_id) is None

        release.set()
        await asyncio.wait_for(producer_task, timeout=5)
        final = await tm.get_task(task_id)
        assert final is not None and final.status == TaskStatus.COMPLETED
        assert [row.status for row in rows] == ["ok"]
        assert await _error_entries(redis, task_id) == 0
