"""TASK-1164 C-2: each replica reports its residency through a Redis heartbeat.

Key ``vllm:residency:<pool>:<pod>``, TTL 30 s, written every 10 s and right after any
engine load/unload; the value is exactly the ``GET /api/v1/engines`` snapshot. The gateway
(lane A) aggregates the keys of a pool into per-replica readiness. The shape is pinned by
the committed fixture ``tests/contracts/vllm-residency-heartbeat.fixture.json``.

``REDIS_URL`` blank (or the ``redis`` package absent) disables the heartbeat, said once at
startup — the tick loop still runs, because it is also what makes an IDLE replica pull the
control plane (and so converge on ``pins`` / ``evict``) without waiting for a request.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

from httpx import ASGITransport, AsyncClient

from hope_vllm.core.config import Settings
from hope_vllm.core.residency_heartbeat import (
    HEARTBEAT_INTERVAL_S,
    HEARTBEAT_TTL_S,
    ResidencyHeartbeat,
    build_residency_heartbeat,
    heartbeat_key,
    pod_name,
)
from hope_vllm.engine.pool import EnginePool
from hope_vllm.main import create_app
from hope_vllm.tests.conftest import HEADERS, SLUG, serving_spec_payload
from hope_vllm.tests.fakes import FakeEngineFactory, FakeSpecResolver
from hope_vllm.tests.unit.test_engine_pool import config, make_spec

FIXTURE_V2 = (
    Path(__file__).resolve().parents[6] / "tests/contracts/vllm-residency-heartbeat.v2.fixture.json"
)
FIXTURE = (
    Path(__file__).resolve().parents[6] / "tests/contracts/vllm-residency-heartbeat.fixture.json"
)


class FakeRedis:
    """Records `set` / `delete`; can be told to fail."""

    def __init__(self, *, fail: bool = False) -> None:
        self.fail = fail
        self.sets: list[tuple[str, str, int | None]] = []
        self.deletes: list[str] = []
        self.closed = False

    async def set(self, key: str, value: str, ex: int | None = None) -> bool:
        if self.fail:
            raise ConnectionError("redis down")
        self.sets.append((key, value, ex))
        return True

    async def delete(self, *keys: str) -> int:
        if self.fail:
            raise ConnectionError("redis down")
        self.deletes.extend(keys)
        return len(keys)

    async def aclose(self) -> None:
        self.closed = True


def _kind(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int | float):
        return "number"
    return type(value).__name__


def _shape(value: dict[str, Any]) -> dict[str, str]:
    return {key: _kind(item) for key, item in value.items()}


# ── the contract ────────────────────────────────────────────────────────────


def test_the_key_ttl_and_interval_match_the_contract_fixture() -> None:
    fixture = json.loads(FIXTURE.read_text())
    assert fixture["keyPattern"] == heartbeat_key("<pool>", "<pod>")
    assert fixture["exampleKey"] == heartbeat_key("asr", "hope-vllm-asr-7c9d8f6b5-x2k4p")
    assert fixture["ttlSeconds"] == HEARTBEAT_TTL_S == 30
    assert fixture["intervalSeconds"] == HEARTBEAT_INTERVAL_S == 10


async def test_the_snapshot_keeps_every_v1_field_a_v1_reader_needs() -> None:
    """v2 (TASK-1165 C-3) is additive: every v1 key keeps its type, so a gateway still reading
    v1 parses a v2 value. Exact keys are pinned by the v2 parity test below."""
    fixture = json.loads(FIXTURE.read_text())["value"]
    pool = EnginePool(FakeEngineFactory(), pool_config=lambda: config(budget=6.0, max_resident=1))
    await pool.warm(make_spec())

    snapshot = json.loads(json.dumps(pool.snapshot()))  # what goes over the wire

    v1, now = _shape(fixture), _shape(snapshot)
    assert {k: now[k] for k in v1} == v1
    v1_loaded, now_loaded = _shape(fixture["loaded"][0]), _shape(snapshot["loaded"][0])
    assert {k: now_loaded[k] for k in v1_loaded} == v1_loaded


async def test_the_published_value_has_exactly_the_v2_fixture_keys_and_types() -> None:
    fixture = json.loads(FIXTURE_V2.read_text())["value"]
    pool = EnginePool(FakeEngineFactory(), pool_config=lambda: config(budget=6.0, max_resident=1))
    await pool.warm(make_spec())
    redis = FakeRedis()
    heartbeat = ResidencyHeartbeat(
        snapshot=pool.snapshot,
        pool="asr",
        pod="p-1",
        redis=redis,
        gpu=lambda: dict(fixture["gpu"]),
    )

    await heartbeat.publish()

    value = json.loads(redis.sets[0][1])
    assert value["schema_version"] == 2
    assert _shape(value) == _shape(fixture)
    assert _shape(value["gpu"]) == _shape(fixture["gpu"])
    assert value["reloading"] == []


async def test_the_gpu_is_null_without_nvml_and_reloading_defaults_to_empty() -> None:
    redis = FakeRedis()
    heartbeat = ResidencyHeartbeat(
        snapshot=lambda: {"loaded": []}, pool="asr", pod="p-1", redis=redis
    )
    await heartbeat.publish()
    value = json.loads(redis.sets[0][1])
    assert value["gpu"] is None
    assert value["reloading"] == []


async def test_lane_s_shape_and_reloading_pass_through_unchanged() -> None:
    fixture = json.loads(FIXTURE_V2.read_text())["value"]
    redis = FakeRedis()
    heartbeat = ResidencyHeartbeat(
        snapshot=lambda: {"loaded": fixture["loaded"], "reloading": fixture["reloading"]},
        pool="asr",
        pod="p-1",
        redis=redis,
    )
    await heartbeat.publish()
    value = json.loads(redis.sets[0][1])
    assert value["loaded"] == fixture["loaded"]
    assert value["reloading"] == fixture["reloading"]


def test_the_pod_is_this_hosts_name() -> None:
    import socket

    assert pod_name() == socket.gethostname()


# ── publishing ──────────────────────────────────────────────────────────────


async def test_publish_writes_the_snapshot_as_json_with_a_30s_ttl() -> None:
    redis = FakeRedis()
    snapshot = {"loaded": [], "loading": []}
    heartbeat = ResidencyHeartbeat(snapshot=lambda: snapshot, pool="asr", pod="p-1", redis=redis)

    assert await heartbeat.publish() is True

    ((key, value, ex),) = redis.sets
    assert key == "vllm:residency:asr:p-1"
    # v2 is additive over the snapshot: every snapshot key survives untouched.
    written = json.loads(value)
    assert {k: written[k] for k in snapshot} == snapshot
    assert ex == 30


async def test_a_redis_failure_never_raises() -> None:
    heartbeat = ResidencyHeartbeat(
        snapshot=lambda: {}, pool="asr", pod="p-1", redis=FakeRedis(fail=True)
    )
    assert await heartbeat.publish() is False
    await heartbeat.withdraw()  # nor does withdrawing


async def test_the_loop_publishes_at_once_then_on_every_kick_and_ticks_each_time() -> None:
    redis = FakeRedis()
    ticks: list[int] = []
    heartbeat = ResidencyHeartbeat(
        snapshot=lambda: {},
        pool="asr",
        pod="p-1",
        redis=redis,
        interval_s=60.0,
        on_tick=lambda: ticks.append(1),
    )
    task = asyncio.create_task(heartbeat.run())
    try:
        await asyncio.sleep(0.02)
        assert len(redis.sets) == 1
        heartbeat.kick()  # a load / unload: report now, not in 60 s
        await asyncio.sleep(0.02)
        assert len(redis.sets) == 2
        assert len(ticks) == 2
    finally:
        task.cancel()


async def test_the_loop_repeats_on_its_interval() -> None:
    redis = FakeRedis()
    heartbeat = ResidencyHeartbeat(
        snapshot=lambda: {}, pool="asr", pod="p-1", redis=redis, interval_s=0.02
    )
    task = asyncio.create_task(heartbeat.run())
    await asyncio.sleep(0.09)
    task.cancel()
    assert len(redis.sets) >= 3


async def test_without_redis_the_loop_still_ticks(settings: Settings) -> None:
    ticks: list[int] = []
    heartbeat = build_residency_heartbeat(
        settings, snapshot=dict, on_tick=lambda: ticks.append(1), interval_s=0.02
    )
    assert heartbeat.enabled is False
    assert heartbeat.disabled_reason is not None
    assert "REDIS_URL" in heartbeat.disabled_reason
    task = asyncio.create_task(heartbeat.run())
    await asyncio.sleep(0.05)
    task.cancel()
    assert len(ticks) >= 2
    assert await heartbeat.publish() is False


# ── wired into the app ──────────────────────────────────────────────────────


async def test_the_app_reports_at_start_after_a_warm_and_withdraws_at_shutdown(
    settings: Settings,
) -> None:
    redis = FakeRedis()
    resolver = FakeSpecResolver()
    resolver.specs[SLUG] = serving_spec_payload()
    app = create_app(
        settings,
        engine_factory=FakeEngineFactory(),
        serving_spec_client=resolver,
        residency_redis=redis,
    )
    key = heartbeat_key("default", pod_name())
    async with app.router.lifespan_context(app):
        await asyncio.sleep(0.02)
        assert [k for k, _, _ in redis.sets] == [key]
        assert json.loads(redis.sets[0][1])["loaded"] == []

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as client:
            response = await client.post(
                "/api/v1/engines/warm", json={"model": SLUG}, headers=HEADERS
            )
            assert response.status_code == 200
        await asyncio.sleep(0.02)
        latest = json.loads(redis.sets[-1][1])
        assert [e["slug"] for e in latest["loaded"]] == [SLUG]

    assert redis.deletes == [key]
    assert redis.closed is True


async def test_a_kick_that_lands_with_the_cancel_never_keeps_the_loop_alive() -> None:
    """Shutdown cancels the loop; a load/unload may kick it in the same instant."""
    heartbeat = ResidencyHeartbeat(
        snapshot=lambda: {}, pool="asr", pod="p-1", redis=FakeRedis(), interval_s=60.0
    )
    task = asyncio.create_task(heartbeat.run())
    await asyncio.sleep(0.01)
    heartbeat.kick()
    task.cancel()
    done, _ = await asyncio.wait({task}, timeout=1.0)
    assert done == {task}
