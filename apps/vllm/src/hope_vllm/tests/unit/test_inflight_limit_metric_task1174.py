"""TASK-1174 AC-2 / C-1: ``hope_vllm_inflight_limit{model}`` is the lease cap of a resident engine.

It is ``(maxNumSeqs or DEFAULT_MAX_NUM_SEQS) × inflight_factor`` — the same number the pool
compares ``resident.inflight`` against before raising ``EngineSaturatedError``. Like
``hope_vllm_inflight`` the series is never removed; an unloaded model reads 0.
"""

from __future__ import annotations

import asyncio
import dataclasses

import pytest

from hope_vllm.core import metrics
from hope_vllm.core.pools import PoolConfig
from hope_vllm.engine.base import DEFAULT_MAX_NUM_SEQS
from hope_vllm.engine.pool import EnginePool, EngineReloadingError, EngineSaturatedError
from hope_vllm.spec import ResolvedServingSpec
from hope_vllm.tests.fakes import FakeEngineFactory
from hope_vllm.tests.payloads import serving_spec_payload

FACTOR = 3


def make_spec(slug: str, **overrides: object) -> ResolvedServingSpec:
    return ResolvedServingSpec.model_validate(
        serving_spec_payload(slug=slug, runtimeKey=f"{slug}:v1", vramGiB=2, **overrides)
    )


def make_pool(*, max_resident: int = 4) -> EnginePool:
    cfg = PoolConfig(
        accepted_kinds=frozenset({"asr"}),
        pins=(),
        vram_budget_gib=100.0,
        max_resident=max_resident,
        inflight_factor=FACTOR,
    )
    return EnginePool(FakeEngineFactory(), pool_config=lambda: cfg, clock=lambda: 100.0)


def limit(slug: str) -> float:
    return metrics.INFLIGHT_LIMIT.labels(model=slug)._value.get()  # noqa: SLF001


async def test_limit_is_max_num_seqs_times_factor() -> None:
    pool = make_pool()
    async with pool.lease(make_spec("limit-explicit", maxNumSeqs=8)):
        assert limit("limit-explicit") == 8 * FACTOR


async def test_limit_uses_default_max_num_seqs_when_unset() -> None:
    pool = make_pool()
    async with pool.lease(make_spec("limit-default", maxNumSeqs=None)):
        assert limit("limit-default") == DEFAULT_MAX_NUM_SEQS * FACTOR


async def test_lease_refused_exactly_at_the_gauge_value() -> None:
    pool = make_pool()
    spec = make_spec("limit-edge", maxNumSeqs=2)
    async with pool.lease(spec):
        cap = int(limit("limit-edge"))
    assert cap == 2 * FACTOR

    held = []
    try:
        for _ in range(cap):  # in-flight 0..cap-1 are accepted
            lease = pool.lease(spec)
            await lease.__aenter__()
            held.append(lease)
        with pytest.raises(EngineSaturatedError):  # in-flight == gauge: refused
            async with pool.lease(spec):
                pass
    finally:
        for lease in held:
            await lease.__aexit__(None, None, None)


async def test_limit_reads_zero_after_the_engine_is_evicted_and_after_close() -> None:
    pool = make_pool(max_resident=1)
    async with pool.lease(make_spec("limit-a", maxNumSeqs=4)):
        pass
    assert limit("limit-a") == 4 * FACTOR

    async with pool.lease(make_spec("limit-b", maxNumSeqs=5)):  # evicts limit-a
        pass
    assert limit("limit-a") == 0
    assert limit("limit-b") == 5 * FACTOR

    await pool.close()
    assert limit("limit-b") == 0


def make_keyed(slug: str, key: str, **overrides: object) -> ResolvedServingSpec:
    return ResolvedServingSpec.model_validate(
        serving_spec_payload(slug=slug, runtimeKey=key, vramGiB=2, **overrides)
    )


async def test_limit_is_the_sum_over_every_resident_engine_of_one_slug() -> None:
    # `hope_vllm_inflight{model}` is one gauge per slug, summed over its engines (two runtime
    # keys of one slug are both resident after a row edit), so the limit sums their caps.
    pool = make_pool()
    v1 = make_keyed("limit-sum", "limit-sum:v1", maxNumSeqs=2)
    v2 = make_keyed("limit-sum", "limit-sum:v2", maxNumSeqs=3)
    async with pool.lease(v1), pool.lease(v2):
        assert limit("limit-sum") == (2 + 3) * FACTOR
    await pool.unload("limit-sum:v1")
    assert limit("limit-sum") == 3 * FACTOR


async def test_limit_follows_a_rewarm_to_a_new_engine_shape() -> None:
    pool = make_pool()
    async with pool.lease(make_keyed("limit-rw", "limit-rw:v1", maxNumSeqs=2)):
        pass
    assert limit("limit-rw") == 2 * FACTOR
    await pool.warm(make_keyed("limit-rw", "limit-rw:v1", maxNumSeqs=6))
    assert limit("limit-rw") == 6 * FACTOR


async def test_limit_reads_zero_after_an_admin_unload() -> None:
    pool = make_pool()
    async with pool.lease(make_spec("limit-un", maxNumSeqs=4)):
        pass
    assert limit("limit-un") == 4 * FACTOR
    await pool.unload("limit-un:v1", force=True)
    assert limit("limit-un") == 0


# ── lane V3: the limit follows the leases `hope_vllm_inflight` counts ─────────
#
# limit(slug) = Σ cap over every engine of the slug that can accept a lease NOW or holds a
# lease counted in `hope_vllm_inflight{model=slug}`. So in-flight ÷ limit stays ≤ 1 through
# forced drains, and an engine that accepts nothing and holds nothing contributes 0 even
# before its shutdown returns.


class CountingConfig:
    """The injected ``pool_config`` callable: counts parses, lets a test change the factor."""

    def __init__(self, *, budget: float = 100.0, max_resident: int = 4, factor: int = FACTOR):
        self.calls = 0
        self.value = PoolConfig(
            accepted_kinds=frozenset({"asr"}),
            pins=(),
            vram_budget_gib=budget,
            max_resident=max_resident,
            inflight_factor=factor,
        )

    def __call__(self) -> PoolConfig:
        self.calls += 1
        return self.value


def pool_with(
    factory: FakeEngineFactory, cfg: CountingConfig, *, drain_s: float = 1.0
) -> EnginePool:
    return EnginePool(factory, pool_config=cfg, unload_drain_s=drain_s)


def sized(slug: str, key: str, *, vram: float, seqs: int) -> ResolvedServingSpec:
    return ResolvedServingSpec.model_validate(
        serving_spec_payload(slug=slug, runtimeKey=key, vramGiB=vram, maxNumSeqs=seqs)
    )


def inflight(slug: str) -> float:
    return metrics.INFLIGHT.labels(model=slug)._value.get()  # noqa: SLF001


def assert_ratio_at_most_one(slug: str) -> None:
    assert inflight(slug) <= limit(slug), (inflight(slug), limit(slug))


async def hold(pool: EnginePool, spec: ResolvedServingSpec, **kwargs: bool) -> object:
    lease = pool.lease(spec, **kwargs)
    await lease.__aenter__()
    return lease


async def let_go(lease: object) -> None:
    await lease.__aexit__(None, None, None)  # type: ignore[attr-defined]


async def until(predicate, timeout: float = 3.0) -> None:  # type: ignore[no-untyped-def]
    for _ in range(int(timeout / 0.005)):
        if predicate():
            return
        await asyncio.sleep(0.005)
    raise AssertionError("condition never held")


async def test_a_forced_unload_keeps_its_cap_while_its_dropped_leases_are_counted() -> None:
    # (a) Tenant engine A of slug s is force-unloaded with a lease held while SYSTEM engine
    # B of s stays resident and saturated.
    slug = "v3-forced"
    factory = FakeEngineFactory(shutdown_delay_s=0.05)
    pool = pool_with(factory, CountingConfig(), drain_s=0.05)
    a = sized(slug, f"{slug}:tenant", vram=2, seqs=1)
    b = sized(slug, f"{slug}:system", vram=2, seqs=1)
    on_a = await hold(pool, a)
    on_b = [await hold(pool, b) for _ in range(FACTOR)]  # B at its cap
    assert limit(slug) == 2 * FACTOR
    assert_ratio_at_most_one(slug)

    unloading = asyncio.create_task(pool.unload(a.runtime_key, force=True))
    await asyncio.sleep(0.01)  # draining: A accepts nothing, its lease still counts
    assert limit(slug) == 2 * FACTOR
    assert_ratio_at_most_one(slug)
    drained = await unloading  # drain timed out, A shut down, its lease is "dropped"…
    assert drained is False
    assert inflight(slug) == FACTOR + 1  # …but still counted until its holder lets go
    assert limit(slug) == 2 * FACTOR
    assert_ratio_at_most_one(slug)

    await let_go(on_a)  # the dropped lease stops being counted: A's cap goes with it
    assert inflight(slug) == FACTOR
    assert limit(slug) == FACTOR
    assert_ratio_at_most_one(slug)
    for lease in on_b:
        await let_go(lease)
    assert limit(slug) == FACTOR  # B is resident and accepting


async def test_an_idle_engine_being_unloaded_contributes_nothing_before_its_shutdown() -> None:
    slug = "v3-unload-idle"
    factory = FakeEngineFactory(shutdown_delay_s=0.2)
    pool = pool_with(factory, CountingConfig())
    spec = sized(slug, f"{slug}:v1", vram=2, seqs=2)
    async with pool.lease(spec):
        pass
    unloading = asyncio.create_task(pool.unload(spec.runtime_key))
    await asyncio.sleep(0.05)  # shutting down
    assert factory.engines[spec.runtime_key].shut_down is False
    assert limit(slug) == 0
    await unloading
    assert limit(slug) == 0


async def test_a_swap_counts_the_old_engine_only_while_it_holds_a_lease() -> None:
    # (b) re-warm with room: old engine still holding a lease beside the new resident one.
    slug = "v3-swap"
    factory = FakeEngineFactory(build_delay_s=0.02, shutdown_delay_s=0.2)
    pool = pool_with(factory, CountingConfig(budget=10.0))
    old_spec = sized(slug, f"{slug}:v1", vram=3, seqs=2)
    new_spec = sized(slug, f"{slug}:v1", vram=3, seqs=4)
    await pool.warm(old_spec)
    old = factory.engines[old_spec.runtime_key]

    on_old = await hold(pool, old_spec)
    async with pool.lease(new_spec):  # starts the swap, served by the old engine
        pass
    await until(lambda: factory.engines[old_spec.runtime_key] is not old)  # new one built
    await asyncio.sleep(0.01)
    # Intermediate: the old engine accepts nothing but holds a counted lease.
    assert limit(slug) == (2 + 4) * FACTOR
    assert_ratio_at_most_one(slug)

    await let_go(on_old)  # last counted lease of the old engine
    assert old.shut_down is False  # shutdown has not returned yet…
    assert limit(slug) == 4 * FACTOR  # …but it contributes nothing any more
    await until(lambda: not pool.snapshot()["reloading"])
    assert old.shut_down is True
    assert limit(slug) == 4 * FACTOR


async def test_a_rewarm_whose_drain_times_out_keeps_the_cap_until_the_lease_goes() -> None:
    # (c) the old engine is retired with a lease still held (dropped, still counted).
    slug = "v3-swap-timeout"
    factory = FakeEngineFactory(build_delay_s=0.02)
    pool = pool_with(factory, CountingConfig(budget=10.0), drain_s=0.05)
    old_spec = sized(slug, f"{slug}:v1", vram=3, seqs=2)
    new_spec = sized(slug, f"{slug}:v1", vram=3, seqs=4)
    await pool.warm(old_spec)
    old = factory.engines[old_spec.runtime_key]

    on_old = await hold(pool, old_spec)
    async with pool.lease(new_spec):
        pass
    await until(lambda: not pool.snapshot()["reloading"])
    assert old.shut_down is True
    assert inflight(slug) == 1
    assert limit(slug) == (2 + 4) * FACTOR
    assert_ratio_at_most_one(slug)

    await let_go(on_old)
    assert limit(slug) == 4 * FACTOR


async def test_a_drain_first_rewarm_drops_the_old_cap_when_its_last_lease_goes() -> None:
    # (d) no room for both: the old engine refuses new leases at once.
    slug = "v3-drain-first"
    factory = FakeEngineFactory(build_delay_s=0.05)
    pool = pool_with(factory, CountingConfig(budget=6.0, max_resident=1))
    old_spec = sized(slug, f"{slug}:v1", vram=4, seqs=2)
    new_spec = sized(slug, f"{slug}:v1", vram=5, seqs=4)
    await pool.warm(old_spec)

    on_old = await hold(pool, old_spec)
    with pytest.raises(EngineReloadingError):
        async with pool.lease(new_spec):
            pass
    assert limit(slug) == 2 * FACTOR  # its lease is still counted
    assert_ratio_at_most_one(slug)

    await let_go(on_old)
    assert limit(slug) == 0  # accepts nothing, holds nothing; the new one is not built
    await until(lambda: not pool.snapshot()["reloading"])
    assert limit(slug) == 4 * FACTOR


async def test_a_failed_rewarm_drops_the_old_cap_with_its_last_lease() -> None:
    # (e) a failed swap build: the model goes absent, the old engine stops leasing.
    slug = "v3-failed"
    factory = FakeEngineFactory()
    pool = pool_with(factory, CountingConfig(budget=10.0))
    old_spec = sized(slug, f"{slug}:v1", vram=3, seqs=2)
    await pool.warm(old_spec)
    on_old = await hold(pool, old_spec)
    factory.fail_with = RuntimeError("CUDA out of memory")

    async with pool.lease(sized(slug, f"{slug}:v1", vram=4, seqs=4)):
        pass
    await asyncio.sleep(0.01)  # the build failed; the old engine drains
    assert inflight(slug) == 1
    assert limit(slug) == 2 * FACTOR
    assert_ratio_at_most_one(slug)

    await let_go(on_old)
    assert limit(slug) == 0  # before its shutdown, and before the drain loop notices
    await until(lambda: not pool.snapshot()["reloading"])
    assert limit(slug) == 0


async def test_an_lru_victim_being_released_contributes_nothing() -> None:
    # (f) the victim sits in `_releasing` until its shutdown returns; it holds no lease.
    factory = FakeEngineFactory(shutdown_delay_s=0.2)
    pool = pool_with(factory, CountingConfig(max_resident=1))
    victim = sized("v3-lru-a", "v3-lru-a:v1", vram=2, seqs=2)
    async with pool.lease(victim):
        pass
    assert limit("v3-lru-a") == 2 * FACTOR

    loading = asyncio.create_task(pool.warm(sized("v3-lru-b", "v3-lru-b:v1", vram=2, seqs=3)))
    await asyncio.sleep(0.05)  # the victim is shutting down
    assert factory.engines["v3-lru-a:v1"].shut_down is False
    assert limit("v3-lru-a") == 0
    await loading
    assert limit("v3-lru-a") == 0
    assert limit("v3-lru-b") == 3 * FACTOR


async def test_a_changed_factor_shows_without_a_second_config_parse_per_lease() -> None:
    # (g) one parse per lease on a resident engine — the admission's own, nothing more.
    slug = "v3-factor"
    cfg = CountingConfig()
    pool = pool_with(FakeEngineFactory(), cfg)
    spec = sized(slug, f"{slug}:v1", vram=2, seqs=2)
    await pool.warm(spec)

    before = cfg.calls
    async with pool.lease(spec):
        pass
    assert cfg.calls - before == 1

    cfg.value = dataclasses.replace(cfg.value, inflight_factor=5)
    before = cfg.calls
    async with pool.lease(spec):
        assert limit(slug) == 2 * 5
    assert cfg.calls - before == 1
    assert limit(slug) == 2 * 5


async def test_close_during_a_rewarm_ends_at_zero() -> None:
    # (h)
    slug = "v3-close"
    factory = FakeEngineFactory(build_delay_s=1.0)
    pool = pool_with(factory, CountingConfig(budget=10.0))
    await pool.warm(sized(slug, f"{slug}:v1", vram=3, seqs=2))
    async with pool.lease(sized(slug, f"{slug}:v1", vram=4, seqs=4)):
        pass
    assert pool.snapshot()["reloading"]

    await pool.close()
    assert limit(slug) == 0
