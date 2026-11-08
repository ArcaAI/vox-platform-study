"""TASK-1165 AC-4 (vLLM side): an engine SIZE change re-warms the resident engine.

The runtime key pins the WEIGHTS (``weights_identity``); the engine SHAPE (``vramGiB``,
``maxNumSeqs``, ``enforceEager``) is a separate comparison. A lease or a control-plane
refresh bringing the same runtime key at a different shape re-warms it, per replica:

* room for both engines → build the new one, swap new leases to it, drain the old;
* no room → refuse new leases (503 ``model_reloading``), drain, shut down, rebuild;
* a failed rebuild → the model is absent, and that shape is not retried until it changes.

The pool snapshot (heartbeat C-3 v2) reports ``loaded[].shape`` and ``reloading[]``.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient
from prometheus_client import REGISTRY

from hope_vllm.engine.pool import (
    MODEL_RELOADING,
    EngineLoadError,
    EnginePool,
    EngineReloadingError,
    PoolConfig,
)
from hope_vllm.main import create_app
from hope_vllm.spec import ResolvedServingSpec
from hope_vllm.tests.conftest import HEADERS, RUNTIME_KEY, SLUG, serving_spec_payload
from hope_vllm.tests.fakes import FakeEngineFactory, FakeSpecResolver

FIXTURE_V2 = (
    Path(__file__).resolve().parents[6] / "tests/contracts/vllm-residency-heartbeat.v2.fixture.json"
)


def spec(**overrides: object) -> ResolvedServingSpec:
    return ResolvedServingSpec.model_validate(serving_spec_payload(**overrides))


def make_pool(
    factory: FakeEngineFactory,
    *,
    budget: float,
    max_resident: int = 2,
    pins: tuple[str, ...] = (),
    unload_drain_s: float = 1.0,
) -> EnginePool:
    cfg = PoolConfig(
        accepted_kinds=frozenset({"asr"}),
        pins=pins,
        vram_budget_gib=budget,
        max_resident=max_resident,
    )
    return EnginePool(factory, pool_config=lambda: cfg, unload_drain_s=unload_drain_s)


def shape(vram: float, seqs: int = 64, eager: bool = False) -> dict[str, Any]:
    return {"vram_gib": vram, "max_num_seqs": seqs, "enforce_eager": eager}


def rewarms(result: str) -> float:
    value = REGISTRY.get_sample_value("hope_vllm_engine_rewarms_total", {"result": result})
    return value or 0.0


async def settled(pool: EnginePool) -> None:
    for _ in range(500):
        if not pool.snapshot()["reloading"]:
            return
        await asyncio.sleep(0.01)
    raise AssertionError("the re-warm never finished")


# ── the shape is reported ───────────────────────────────────────────────────


async def test_the_snapshot_reports_the_shape_each_engine_was_built_with() -> None:
    pool = make_pool(FakeEngineFactory(), budget=6.0)
    await pool.warm(spec(vramGiB=3, maxNumSeqs=None, enforceEager=None))

    snap = pool.snapshot()

    # Normalised exactly as the backend builds it: None → the default cap, None → eager off.
    assert snap["loaded"][0]["shape"] == shape(3.0)
    assert snap["reloading"] == []


async def test_the_snapshot_keys_match_the_v2_heartbeat_contract() -> None:
    fixture = json.loads(FIXTURE_V2.read_text())["value"]
    factory = FakeEngineFactory(build_delay_s=0.05)
    pool = make_pool(factory, budget=10.0)
    await pool.warm(spec(vramGiB=3))
    async with pool.lease(spec(vramGiB=4)):
        snap = json.loads(json.dumps(pool.snapshot()))

    # `schema_version` and `gpu` are the heartbeat's own (lane I), not the pool's.
    assert set(snap) == set(fixture) - {"schema_version", "gpu"}
    assert set(snap["loaded"][0]) == set(fixture["loaded"][0])
    assert set(snap["loaded"][0]["shape"]) == set(fixture["loaded"][0]["shape"])
    assert set(snap["reloading"][0]) == set(fixture["reloading"][0])
    await settled(pool)


# ── shape change with room: build beside, swap, drain the old ────────────────


async def test_a_shape_change_with_room_swaps_without_refusing_anyone() -> None:
    factory = FakeEngineFactory(build_delay_s=0.05)
    pool = make_pool(factory, budget=10.0)
    await pool.warm(spec(vramGiB=3))
    old = factory.engines[RUNTIME_KEY]
    swapped_before = rewarms("swapped")

    # The request that brings the new shape is served at once by the engine in force.
    async with pool.lease(spec(vramGiB=4)) as engine:
        assert engine is old
    async with pool.lease(spec(vramGiB=4)) as engine:
        assert engine is old  # still building: the old engine keeps serving
    assert pool.snapshot()["resident_gib"] == 7.0  # both on the GPU meanwhile

    await settled(pool)

    async with pool.lease(spec(vramGiB=4)) as engine:
        assert engine is not old
        assert engine is factory.engines[RUNTIME_KEY]
    assert old.shut_down is True
    assert factory.builds == [RUNTIME_KEY, RUNTIME_KEY]
    (entry,) = pool.snapshot()["loaded"]
    assert entry["shape"] == shape(4.0)
    assert pool.snapshot()["resident_gib"] == 4.0
    assert rewarms("swapped") == swapped_before + 1


async def test_the_old_engine_is_drained_before_it_shuts_down_after_a_swap() -> None:
    factory = FakeEngineFactory(build_delay_s=0.02)
    pool = make_pool(factory, budget=10.0)
    await pool.warm(spec(vramGiB=3))
    old = factory.engines[RUNTIME_KEY]

    async with pool.lease(spec(vramGiB=3)):  # a decode held on the old engine
        async with pool.lease(spec(vramGiB=4)):
            pass
        await asyncio.sleep(0.1)  # the new engine is built and swapped in
        assert pool.snapshot()["loaded"][0]["shape"] == shape(4.0)
        assert old.shut_down is False  # its decode is still running
        assert pool.idle() is False
    await settled(pool)
    assert old.shut_down is True


# ── shape change without room: refuse, drain, shut down, rebuild ─────────────


async def test_a_shape_change_without_room_refuses_then_rebuilds_at_the_new_size() -> None:
    factory = FakeEngineFactory(build_delay_s=0.05)
    pool = make_pool(factory, budget=6.0, max_resident=1)
    await pool.warm(spec(vramGiB=4))
    old = factory.engines[RUNTIME_KEY]
    rebuilt_before = rewarms("rebuilt")

    with pytest.raises(EngineReloadingError) as refused:
        async with pool.lease(spec(vramGiB=5)):
            pass
    # An EngineLoadError: the OpenAI route renders it as a 503 carrying the code.
    assert isinstance(refused.value, EngineLoadError)
    assert refused.value.code == MODEL_RELOADING == "model_reloading"
    with pytest.raises(EngineReloadingError):  # every lease meanwhile, whatever its shape
        async with pool.lease(spec(vramGiB=4)):
            pass

    await settled(pool)

    # Release before build: vLLM checks free GPU memory at startup.
    assert factory.events.index(("shutdown_done", RUNTIME_KEY)) < len(factory.events) - 1
    assert factory.events[-1] == ("build", RUNTIME_KEY)
    assert old.shut_down is True
    async with pool.lease(spec(vramGiB=5)) as engine:
        assert engine is factory.engines[RUNTIME_KEY] and engine is not old
    assert pool.snapshot()["loaded"][0]["shape"] == shape(5.0)
    assert rewarms("rebuilt") == rebuilt_before + 1


async def test_without_room_the_held_leases_drain_before_the_old_engine_goes() -> None:
    factory = FakeEngineFactory()
    pool = make_pool(factory, budget=6.0, max_resident=1)
    await pool.warm(spec(vramGiB=4))
    old = factory.engines[RUNTIME_KEY]

    async with pool.lease(spec(vramGiB=4)):
        with pytest.raises(EngineReloadingError):
            async with pool.lease(spec(vramGiB=5)):
                pass
        await asyncio.sleep(0.05)
        assert old.shut_down is False
        assert factory.builds == [RUNTIME_KEY]
    await settled(pool)
    assert old.shut_down is True
    assert factory.builds == [RUNTIME_KEY, RUNTIME_KEY]


async def test_warm_waits_for_the_rewarm_and_returns_the_new_engine() -> None:
    factory = FakeEngineFactory(build_delay_s=0.02)
    pool = make_pool(factory, budget=6.0, max_resident=1)
    await pool.warm(spec(vramGiB=4))

    _, already = await pool.warm(spec(vramGiB=5))

    assert already is False
    assert pool.snapshot()["loaded"][0]["shape"] == shape(5.0)
    assert pool.snapshot()["reloading"] == []


# ── the snapshot while it runs ──────────────────────────────────────────────


async def test_the_snapshot_lists_the_rewarm_while_it_runs() -> None:
    factory = FakeEngineFactory(build_delay_s=0.1)
    pool = make_pool(factory, budget=10.0)
    await pool.warm(spec(vramGiB=3))

    async with pool.lease(spec(vramGiB=4, maxNumSeqs=32, enforceEager=True)):
        pass
    snap = pool.snapshot()

    assert snap["reloading"] == [
        {
            "runtime_key": RUNTIME_KEY,
            "slug": SLUG,
            "from_shape": shape(3.0),
            "to_shape": shape(4.0, 32, True),
        }
    ]
    assert snap["loading"] == []  # a re-warm is reported once, as `reloading`
    assert snap["loaded"][0]["shape"] == shape(3.0)  # what is serving NOW
    await settled(pool)
    assert pool.snapshot()["loaded"][0]["shape"] == shape(4.0, 32, True)


# ── pins re-warm on refresh, with no traffic ─────────────────────────────────


async def test_a_pinned_engine_rewarms_on_the_next_refresh_without_traffic() -> None:
    factory = FakeEngineFactory()
    pool = make_pool(factory, budget=6.0, max_resident=1, pins=(SLUG,))
    current = {"spec": spec(vramGiB=4)}

    async def resolve(slug: str) -> ResolvedServingSpec:
        return current["spec"]

    await pool.warm_pins(resolve)
    current["spec"] = spec(vramGiB=5)
    await pool.refresh_pins(resolve)

    (entry,) = pool.snapshot()["loaded"]
    assert entry["shape"] == shape(5.0)
    assert entry["pinned"] is True
    assert factory.builds == [RUNTIME_KEY, RUNTIME_KEY]


# ── a failed rebuild: absent, and not retried until the spec changes ─────────


async def test_a_failed_rebuild_leaves_the_model_absent_and_is_not_retried() -> None:
    factory = FakeEngineFactory()
    pool = make_pool(factory, budget=6.0, max_resident=1)
    await pool.warm(spec(vramGiB=4))
    failed_before = rewarms("failed")
    factory.fail_with = RuntimeError("CUDA out of memory")

    with pytest.raises(EngineReloadingError):
        async with pool.lease(spec(vramGiB=5)):
            pass
    await settled(pool)

    assert pool.snapshot()["loaded"] == []
    assert pool.snapshot()["reloading"] == []
    assert rewarms("failed") == failed_before + 1
    # The same shape is refused by name and never rebuilt — no crash loop.
    factory.fail_with = None
    for _ in range(3):
        with pytest.raises(EngineLoadError) as refused:
            async with pool.lease(spec(vramGiB=5)):
                pass
        assert refused.value.code == "ENGINE_RELOAD_FAILED"
    assert factory.builds == [RUNTIME_KEY, RUNTIME_KEY]

    # The spec changes again: it loads.
    async with pool.lease(spec(vramGiB=4.5)):
        pass
    assert pool.snapshot()["loaded"][0]["shape"] == shape(4.5)


async def test_a_failed_swap_build_also_takes_the_old_engine_down() -> None:
    factory = FakeEngineFactory()
    pool = make_pool(factory, budget=10.0)
    await pool.warm(spec(vramGiB=3))
    old = factory.engines[RUNTIME_KEY]
    factory.fail_with = RuntimeError("CUDA out of memory")

    async with pool.lease(spec(vramGiB=4)) as engine:
        assert engine is old  # no refusal while it builds
    await settled(pool)

    assert old.shut_down is True
    assert pool.snapshot()["loaded"] == []
    with pytest.raises(EngineLoadError):
        async with pool.lease(spec(vramGiB=4)):
            pass


async def test_a_failed_pin_rewarm_is_not_rebuilt_on_every_refresh() -> None:
    factory = FakeEngineFactory()
    pool = make_pool(factory, budget=6.0, max_resident=1, pins=(SLUG,))
    current = {"spec": spec(vramGiB=4)}

    async def resolve(slug: str) -> ResolvedServingSpec:
        return current["spec"]

    await pool.warm_pins(resolve)
    current["spec"] = spec(vramGiB=5)
    factory.fail_with = RuntimeError("CUDA out of memory")
    for _ in range(3):
        with pytest.raises(EngineLoadError):
            await pool.refresh_pins(resolve)

    assert factory.builds == [RUNTIME_KEY, RUNTIME_KEY]
    assert pool.snapshot()["loaded"] == []
    assert pool.pending_pins() == [(SLUG, "asr")]


# ── close mid-rewarm ────────────────────────────────────────────────────────


async def test_close_during_a_rewarm_shuts_both_engines_down() -> None:
    factory = FakeEngineFactory(build_delay_s=1.0)
    pool = make_pool(factory, budget=10.0)
    await pool.warm(spec(vramGiB=3))
    old = factory.engines[RUNTIME_KEY]
    async with pool.lease(spec(vramGiB=4)):
        pass

    await pool.close()

    assert old.shut_down is True
    assert pool.snapshot()["reloading"] == []
    assert pool.snapshot()["resident_gib"] == 0


# ── GET /api/v1/engines ─────────────────────────────────────────────────────


async def test_get_engines_carries_the_shape_and_the_reloading_list(settings) -> None:  # type: ignore[no-untyped-def]
    resolver = FakeSpecResolver()
    app = create_app(settings, engine_factory=FakeEngineFactory(), serving_spec_client=resolver)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as client:
        warmed = await client.post("/api/v1/engines/warm", json={"model": SLUG}, headers=HEADERS)
        assert warmed.status_code == 200, warmed.text

        body = (await client.get("/api/v1/engines")).json()

    assert body["loaded"][0]["shape"] == shape(3.0)
    assert body["reloading"] == []
