"""TASK-1164 AC-4 / C-2: unloading an engine — declarative ``evict`` and the explicit form.

* ``vllm.pools.<pool>.evict`` lists SLUGS the platform admin wants OUT of the pool. Each
  replica unloads every resident engine of the SYSTEM row of that slug (any version) on its
  next control-plane refresh, and refuses to load it again while it is listed. A slug both
  pinned and evicted is a config error: the whole map is refused.
* Unload = stop admitting new leases (``EngineUnloadingError`` → 503 ``model_unloading``),
  wait for in-flight leases up to the drain window, then shut the engine down (the same
  shared, shielded ``_shutdown`` an LRU eviction uses) so its GPU memory is free.
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from hope_vllm.core.config import Settings
from hope_vllm.core.control_plane import apply_control_plane, parse_pools
from hope_vllm.engine.pool import (
    SYSTEM_TENANT_ID,
    EngineLoadError,
    EngineNotResidentError,
    EnginePinnedError,
    EnginePool,
    EngineUnloadingError,
    PoolConfig,
)
from hope_vllm.spec import ResolvedServingSpec
from hope_vllm.tests.conftest import TENANT_ID, serving_spec_payload
from hope_vllm.tests.fakes import FakeEngineFactory

ASR_POOL: dict[str, Any] = {
    "acceptedKinds": ["asr"],
    "pins": [],
    "vramBudgetGiB": 6,
    "maxResidentEngines": 2,
}


def spec(slug: str = "a", key: str | None = None, **overrides: object) -> ResolvedServingSpec:
    return ResolvedServingSpec.model_validate(
        serving_spec_payload(slug=slug, runtimeKey=key or f"{slug}:v1", vramGiB=2, **overrides)
    )


class MutableConfig:
    def __init__(self, **cfg: Any) -> None:
        self.value = PoolConfig(
            accepted_kinds=frozenset({"asr"}),
            pins=tuple(cfg.get("pins", ())),
            vram_budget_gib=cfg.get("budget", 6.0),
            max_resident=cfg.get("max_resident", 2),
            evict=tuple(cfg.get("evict", ())),
        )

    def __call__(self) -> PoolConfig:
        return self.value

    def set_evict(self, *slugs: str) -> None:
        self.value = PoolConfig(
            accepted_kinds=self.value.accepted_kinds,
            pins=self.value.pins,
            vram_budget_gib=self.value.vram_budget_gib,
            max_resident=self.value.max_resident,
            evict=slugs,
        )


def make_pool(
    factory: FakeEngineFactory, cfg: MutableConfig | None = None, *, drain_s: float = 1.0
) -> tuple[EnginePool, MutableConfig]:
    cfg = cfg or MutableConfig()
    return EnginePool(factory, pool_config=cfg, unload_drain_s=drain_s), cfg


# ── vllm.pools.<pool>.evict ─────────────────────────────────────────────────


def test_evict_is_optional_and_defaults_to_empty() -> None:
    assert parse_pools({"default": ASR_POOL})["default"].evict == ()


def test_evict_is_read_as_slugs() -> None:
    pools = parse_pools({"default": {**ASR_POOL, "evict": ["a", "b"]}})
    assert pools["default"].evict == ("a", "b")


@pytest.mark.parametrize(
    "pool",
    [
        {**ASR_POOL, "pins": ["a"], "evict": ["a"]},
        {**ASR_POOL, "evict": [""]},
        {**ASR_POOL, "evict": "a"},
    ],
)
def test_a_bad_evict_refuses_the_whole_map(pool: dict[str, Any]) -> None:
    settings = Settings()
    before = settings.pool_config()
    served = {"settings": {"vllm.pools": {"value": {"default": pool, "asr": ASR_POOL}}}}
    assert apply_control_plane(settings, served) == []
    assert settings.pool_config() == before


# ── explicit unload ─────────────────────────────────────────────────────────


async def test_unload_shuts_the_engine_down_and_frees_its_budget() -> None:
    factory = FakeEngineFactory()
    pool, _ = make_pool(factory)
    await pool.warm(spec("a"))

    drained = await pool.unload("a:v1")

    assert drained is True
    assert factory.engines["a:v1"].shut_down is True
    snap = pool.snapshot()
    assert snap["loaded"] == []
    assert snap["unloading"] == []
    assert snap["resident_gib"] == 0


async def test_unload_waits_for_in_flight_leases_and_refuses_new_ones_meanwhile() -> None:
    factory = FakeEngineFactory()
    pool, _ = make_pool(factory)
    release = asyncio.Event()

    async def hold() -> None:
        async with pool.lease(spec("a")):
            await release.wait()

    holder = asyncio.create_task(hold())
    await asyncio.sleep(0.01)
    unload = asyncio.create_task(pool.unload("a:v1"))
    await asyncio.sleep(0.05)

    assert factory.engines["a:v1"].shut_down is False  # still decoding
    assert pool.snapshot()["unloading"] == ["a:v1"]
    with pytest.raises(EngineUnloadingError) as refused:
        async with pool.lease(spec("a")):
            pass
    # Subclass of EngineLoadError: the OpenAI route renders it as 503 `model_unloading`.
    assert isinstance(refused.value, EngineLoadError)
    assert refused.value.code == "model_unloading"

    release.set()
    assert await unload is True
    await holder
    assert factory.engines["a:v1"].shut_down is True


async def test_a_lease_held_past_the_drain_window_is_dropped() -> None:
    factory = FakeEngineFactory()
    pool, _ = make_pool(factory, drain_s=0.05)
    release = asyncio.Event()

    async def hold() -> None:
        async with pool.lease(spec("a")):
            await release.wait()

    holder = asyncio.create_task(hold())
    await asyncio.sleep(0.01)

    assert await pool.unload("a:v1") is False  # not drained: forced after the window
    assert factory.engines["a:v1"].shut_down is True
    release.set()
    await holder


async def test_unloading_a_key_that_is_not_resident_is_refused() -> None:
    pool, _ = make_pool(FakeEngineFactory())
    with pytest.raises(EngineNotResidentError):
        await pool.unload("nope:v1")


async def test_a_pinned_engine_is_unloaded_only_with_force() -> None:
    factory = FakeEngineFactory()
    pool, _ = make_pool(factory, MutableConfig(pins=("a",)))

    async def resolve(slug: str) -> ResolvedServingSpec:
        return spec(slug)

    await pool.warm_pins(resolve)
    with pytest.raises(EnginePinnedError):
        await pool.unload("a:v1")
    assert factory.engines["a:v1"].shut_down is False

    assert await pool.unload("a:v1", force=True) is True
    assert factory.engines["a:v1"].shut_down is True


async def test_two_concurrent_unloads_share_one_shutdown() -> None:
    factory = FakeEngineFactory(shutdown_delay_s=0.05)
    pool, _ = make_pool(factory)
    await pool.warm(spec("a"))

    await asyncio.gather(pool.unload("a:v1"), pool.unload("a:v1"))

    assert factory.engines["a:v1"].shutdown_calls == 1


async def test_after_an_explicit_unload_the_next_request_loads_it_again() -> None:
    factory = FakeEngineFactory()
    pool, _ = make_pool(factory)
    await pool.warm(spec("a"))
    await pool.unload("a:v1")

    await pool.warm(spec("a"))

    assert factory.builds == ["a:v1", "a:v1"]


async def test_an_unloading_engine_still_counts_against_the_budget_and_is_never_lru_evicted() -> (
    None
):
    factory = FakeEngineFactory(shutdown_delay_s=0.1)
    pool, _ = make_pool(factory, MutableConfig(budget=4.0, max_resident=2))
    await pool.warm(spec("a"))
    await pool.warm(spec("b"))
    unload = asyncio.create_task(pool.unload("a:v1"))
    await asyncio.sleep(0.02)

    assert pool.snapshot()["resident_gib"] == 4  # a is still on the GPU until shut down
    await unload
    assert pool.snapshot()["resident_gib"] == 2


async def test_every_load_and_unload_notifies_the_residency_listener() -> None:
    changes: list[str] = []
    pool = EnginePool(
        FakeEngineFactory(),
        pool_config=MutableConfig(),
        on_residency_change=lambda: changes.append("x"),
    )
    await pool.warm(spec("a"))
    assert changes == ["x"]
    await pool.unload("a:v1")
    assert changes == ["x", "x"]


# ── declarative evict ───────────────────────────────────────────────────────


async def test_apply_evictions_unloads_every_version_of_the_system_row_of_an_evicted_slug() -> None:
    factory = FakeEngineFactory()
    pool, cfg = make_pool(factory, MutableConfig(budget=6.0, max_resident=3))
    await pool.warm(spec("a", "a:v1"))
    await pool.warm(spec("a", "a:v2"))  # an edited row: the old key is still resident
    await pool.warm(spec("b"))

    cfg.set_evict("a")
    unloaded = await pool.apply_evictions()

    assert sorted(unloaded) == ["a:v1", "a:v2"]
    assert [e["runtime_key"] for e in pool.snapshot()["loaded"]] == ["b:v1"]


async def test_apply_evictions_never_touches_a_tenants_own_row_of_the_same_slug() -> None:
    factory = FakeEngineFactory()
    pool, cfg = make_pool(factory)
    await pool.warm(spec("a", "tenant-row:v1", tenantId=TENANT_ID))

    cfg.set_evict("a")
    assert await pool.apply_evictions() == []
    assert factory.engines["tenant-row:v1"].shut_down is False


async def test_an_evicted_system_slug_is_refused_while_it_is_listed() -> None:
    factory = FakeEngineFactory()
    pool, cfg = make_pool(factory, MutableConfig(evict=("a",)))

    with pytest.raises(EngineUnloadingError):
        await pool.warm(spec("a"))
    assert factory.builds == []

    # A tenant's own row of that slug is not the platform's: it still loads.
    await pool.warm(spec("a", "tenant-row:v1", tenantId=TENANT_ID))

    cfg.set_evict()
    await pool.warm(spec("a"))
    assert sorted(factory.builds) == ["a:v1", "tenant-row:v1"]


async def test_apply_evictions_with_nothing_listed_is_a_no_op() -> None:
    factory = FakeEngineFactory()
    pool, _ = make_pool(factory)
    await pool.warm(spec("a"))
    assert await pool.apply_evictions() == []
    assert spec("a").tenant_id == SYSTEM_TENANT_ID
    assert factory.engines["a:v1"].shut_down is False
