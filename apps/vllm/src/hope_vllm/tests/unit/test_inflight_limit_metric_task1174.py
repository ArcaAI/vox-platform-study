"""TASK-1174 AC-2 / C-1: ``hope_vllm_inflight_limit{model}`` is the lease cap of a resident engine.

It is ``(maxNumSeqs or DEFAULT_MAX_NUM_SEQS) × inflight_factor`` — the same number the pool
compares ``resident.inflight`` against before raising ``EngineSaturatedError``. Like
``hope_vllm_inflight`` the series is never removed; an unloaded model reads 0.
"""

from __future__ import annotations

import pytest

from hope_vllm.core import metrics
from hope_vllm.core.pools import PoolConfig
from hope_vllm.engine.base import DEFAULT_MAX_NUM_SEQS
from hope_vllm.engine.pool import EnginePool, EngineSaturatedError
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
