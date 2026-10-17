"""Finalize / user-lane KV admission (TASK-1069 S2).

LM Studio serves gemma's 8 slots from ONE unified KV pool (65,536 cells). Eight concurrent
note-sized calls (7k prompt + up to 2.4k output) overflowed it and ALL failed. A permit is a
decode slot, not context, so the user lane now also holds an estimated KV cost
(prompt estimate + max_tokens) against ``lmStudioServing.finalizeKvBudgetTokens``: a call that
would overflow QUEUES (bounded wait) instead of failing every in-flight call.

Pinned: the ledger (queue / wake / lone oversize call / no limit), the served setting, and the
endpoint (a second big call waits for the first, then runs; a wait past the bound is a 503).
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient

from text.core.config import Settings
from text.core.effective_config import EffectiveConfigSnapshot
from text.core.runtime_defaults import LM_STUDIO_PROVIDER
from text.models.task import TaskState, TaskStatus
from text.providers.base import ProviderRegistry
from text.services.lane_admission import KvBudgetLedger
from text.services.resizable_semaphore import ResizableSemaphore
from text.services.runtime_limits import apply_live_lane, finalize_kv_ledger


class TestLedger:
    @pytest.mark.asyncio
    async def test_no_limit_admits_anything(self):
        ledger = KvBudgetLedger()
        await ledger.acquire(10**9, timeout=0.01)
        assert ledger.held == 10**9

    @pytest.mark.asyncio
    async def test_a_call_that_would_overflow_waits_until_capacity_is_released(self):
        ledger = KvBudgetLedger(limit=20_000)
        await ledger.acquire(12_000, timeout=1)
        second = asyncio.ensure_future(ledger.acquire(12_000, timeout=2))
        await asyncio.sleep(0.05)
        assert not second.done()
        ledger.release(12_000)
        await asyncio.wait_for(second, timeout=1)
        assert ledger.held == 12_000

    @pytest.mark.asyncio
    async def test_the_wait_is_bounded(self):
        ledger = KvBudgetLedger(limit=20_000)
        await ledger.acquire(12_000, timeout=1)
        with pytest.raises(TimeoutError):
            await ledger.acquire(12_000, timeout=0.05)
        assert ledger.held == 12_000

    @pytest.mark.asyncio
    async def test_a_lone_call_larger_than_the_budget_still_runs(self):
        ledger = KvBudgetLedger(limit=1_000)
        await ledger.acquire(5_000, timeout=0.05)
        assert ledger.held == 5_000

    @pytest.mark.asyncio
    async def test_release_never_goes_negative(self):
        ledger = KvBudgetLedger(limit=10)
        ledger.release(5)
        assert ledger.held == 0


def _snapshot(tokens: object = None, *, ok: bool = True) -> EffectiveConfigSnapshot:
    group: dict = {"parallel": 8, "liveLaneSlots": 2}
    if tokens is not None:
        group["finalizeKvBudgetTokens"] = tokens
    return EffectiveConfigSnapshot(raw={"lmStudioServing": group}, ok=ok)


class TestSetting:
    def test_a_served_value_is_read(self):
        assert _snapshot(32_768).lm_studio_finalize_kv_budget_tokens() == 32_768

    @pytest.mark.parametrize("bad", [0, -5, "9", True, [1]])
    def test_an_invalid_value_is_no_opinion(self, bad):
        assert _snapshot(bad).lm_studio_finalize_kv_budget_tokens() is None

    def test_applied_with_the_live_lane_and_stable_across_refreshes(self):
        state = SimpleNamespace()
        ledger = finalize_kv_ledger(state)
        ledger.held = 500
        apply_live_lane(_snapshot(32_768), state)
        assert finalize_kv_ledger(state) is ledger
        assert ledger.limit == 32_768 and ledger.held == 500

    def test_gateway_down_keeps_the_value(self):
        state = SimpleNamespace()
        apply_live_lane(_snapshot(32_768), state)
        apply_live_lane(_snapshot(10, ok=False), state)
        assert finalize_kv_ledger(state).limit == 32_768


def _task_manager():
    tm = AsyncMock()
    state = TaskState(task_id="t-1", status=TaskStatus.PENDING, provider="lm-studio", model="m")
    tm.create_task = AsyncMock(return_value=state)
    tm.update_task = AsyncMock(return_value=state)
    tm.get_chunks = AsyncMock(return_value=[])
    tm.append_chunk = AsyncMock()
    return tm


def _app():
    from text.main import create_app

    started: list[int] = []
    gate = asyncio.Event()
    app_ref: dict = {}

    async def _generate(*args, **kwargs):
        started.append(finalize_kv_ledger(app_ref["app"].state).held)
        await gate.wait()
        return "ok", "", {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}

    provider = AsyncMock()
    provider.generate = AsyncMock(side_effect=_generate)
    provider.health_check = AsyncMock(return_value=True)
    registry = ProviderRegistry()
    registry.register(LM_STUDIO_PROVIDER, provider)
    settings = Settings(port=5099, log_level="debug")
    app = create_app(settings_override=settings)
    app.state.provider_registry = registry
    app.state.task_manager = _task_manager()
    app.state.settings = settings
    app.state.provider_semaphores = {LM_STUDIO_PROVIDER: ResizableSemaphore(4)}
    app_ref["app"] = app
    return app, started, gate


#: 8000 ASCII bytes -> 4000 estimated prompt tokens, + 2000 max_tokens = 6000 cost
BODY = {"prompt": "x" * 8000, "provider": LM_STUDIO_PROVIDER, "model": "m", "max_tokens": 2000}


async def _post(app):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        return await client.post("/api/v1/generate", json=BODY)


class TestEndpoint:
    @pytest.mark.asyncio
    async def test_a_second_call_that_would_overflow_queues_then_runs(self):
        app, started, gate = _app()
        finalize_kv_ledger(app.state).limit = 8_000  # one 6,000-cost call fits, two do not
        first = asyncio.ensure_future(_post(app))
        await asyncio.sleep(0.2)
        second = asyncio.ensure_future(_post(app))
        await asyncio.sleep(0.3)
        assert started == [6_000]  # the second is queued, not failed, not started
        gate.set()
        r1, r2 = await asyncio.wait_for(asyncio.gather(first, second), timeout=5)
        assert (r1.status_code, r2.status_code) == (200, 200)
        assert started == [6_000, 6_000]
        assert finalize_kv_ledger(app.state).held == 0

    @pytest.mark.asyncio
    async def test_a_wait_past_the_bound_is_a_503_and_leaks_nothing(self, monkeypatch):
        import text.api.endpoints.generate as generate

        monkeypatch.setattr(generate, "_SEMAPHORE_ACQUIRE_TIMEOUT", 0.2)
        app, started, gate = _app()
        finalize_kv_ledger(app.state).limit = 8_000
        first = asyncio.ensure_future(_post(app))
        await asyncio.sleep(0.2)
        second = await asyncio.wait_for(_post(app), timeout=5)
        assert second.status_code == 503
        assert "CONCURRENCY_LIMIT" in second.text
        assert app.state.provider_semaphores[LM_STUDIO_PROVIDER].in_flight == 1
        gate.set()
        assert (await asyncio.wait_for(first, timeout=5)).status_code == 200
        assert finalize_kv_ledger(app.state).held == 0
