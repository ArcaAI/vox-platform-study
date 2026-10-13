"""A live generation borrows user-lane capacity only while the live lane's prompts fit the context.

LM Studio serves gemma with ONE KV cache of ``contextLength`` (65,536) cells shared by its
``parallel`` (8) slots. A permit is a decode slot, not context: the live lane reserved two
permits and, since it learned to borrow idle user-lane permits, could run a live flush on
every free slot. On 2026-10-13 three ~18k-token live flushes ran at once beside three
pre-summaries and the engine refused them ("Context size has been exceeded").

What this suite pins:

  1. ``LiveContextLedger`` — the estimated prompt tokens of the live generations in flight,
     against ``lmStudio.serving.liveLaneContextTokens`` (served as
     ``lmStudioServing.liveLaneContextTokens``); no limit until the control plane answers.
  2. ``acquire_live_permit(..., may_borrow=False)`` waits on the live lane only, even with a
     user permit free; the reserved live permits are never gated (they are the floor).
  3. The endpoint: a live request that would push the in-flight live prompts past the limit
     does not borrow; one that fits does; the ledger is released with the permit.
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
from text.services.lane_admission import (
    LiveContextLedger,
    acquire_live_permit,
    estimated_prompt_tokens,
)
from text.services.resizable_semaphore import ResizableSemaphore
from text.services.runtime_limits import apply_live_lane, live_lane_context, live_lane_semaphore

# ── 1. the ledger and its setting ───────────────────────────────────────────


class TestLedger:
    def test_no_limit_admits_anything(self):
        ledger = LiveContextLedger()
        ledger.hold(10**9)
        assert ledger.fits(10**9) is True

    def test_fits_while_the_held_prompts_plus_this_one_stay_within_the_limit(self):
        ledger = LiveContextLedger(limit=30_000)
        ledger.hold(12_000)
        assert ledger.fits(18_000) is True
        assert ledger.fits(18_001) is False

    def test_release_gives_the_tokens_back_and_never_goes_negative(self):
        ledger = LiveContextLedger(limit=30_000)
        ledger.hold(12_000)
        ledger.release(12_000)
        ledger.release(5)
        assert ledger.held == 0

    def test_the_estimate_is_the_platform_conservative_rule(self):
        # ceil(utf8 bytes / 2) — the same unit as the gateway's realtime prompt budget
        assert estimated_prompt_tokens("abcd", None) == 2
        assert estimated_prompt_tokens("abc", "de") == 3
        assert estimated_prompt_tokens("é", None) == 1


def _snapshot(tokens: object = None, *, ok: bool = True) -> EffectiveConfigSnapshot:
    group: dict = {"parallel": 8, "liveLaneSlots": 2}
    if tokens is not None:
        group["liveLaneContextTokens"] = tokens
    return EffectiveConfigSnapshot(raw={"lmStudioServing": group}, ok=ok)


class TestSetting:
    def test_a_served_value_is_read(self):
        assert _snapshot(72_000).lm_studio_live_lane_context_tokens() == 72_000

    @pytest.mark.parametrize("bad", [0, -5, "72000", True, [1]])
    def test_an_invalid_value_is_no_opinion(self, bad):
        assert _snapshot(bad).lm_studio_live_lane_context_tokens() is None

    def test_applied_from_effective_config(self):
        state = SimpleNamespace()
        apply_live_lane(_snapshot(72_000), state)
        assert live_lane_context(state).limit == 72_000

    def test_no_limit_before_the_control_plane_answers(self):
        assert live_lane_context(SimpleNamespace()).limit is None

    def test_gateway_down_keeps_the_live_value(self):
        state = SimpleNamespace()
        apply_live_lane(_snapshot(72_000), state)
        apply_live_lane(_snapshot(10, ok=False), state)
        assert live_lane_context(state).limit == 72_000

    def test_the_ledger_object_is_stable_across_refreshes(self):
        state = SimpleNamespace()
        ledger = live_lane_context(state)
        ledger.hold(500)
        apply_live_lane(_snapshot(72_000), state)
        assert live_lane_context(state) is ledger
        assert ledger.held == 500


# ── 2. admission ─────────────────────────────────────────────────────────────


class TestNoBorrow:
    @pytest.mark.asyncio
    async def test_a_reserved_live_permit_is_never_gated(self):
        live, user = ResizableSemaphore(1), ResizableSemaphore(2)
        got = await acquire_live_permit(live, user, timeout=1, may_borrow=False)
        assert got is live

    @pytest.mark.asyncio
    async def test_a_full_live_lane_does_not_borrow_when_told_not_to(self):
        live, user = ResizableSemaphore(1), ResizableSemaphore(2)
        await live.acquire()
        with pytest.raises(TimeoutError):
            await acquire_live_permit(live, user, timeout=0.05, may_borrow=False)
        assert (live.in_flight, user.in_flight) == (1, 0)

    @pytest.mark.asyncio
    async def test_it_waits_for_the_live_lane_instead(self):
        live, user = ResizableSemaphore(1), ResizableSemaphore(2)
        await live.acquire()
        waiter = asyncio.create_task(acquire_live_permit(live, user, timeout=2, may_borrow=False))
        await asyncio.sleep(0.01)
        live.release()
        assert await asyncio.wait_for(waiter, timeout=1) is live
        assert (live.in_flight, user.in_flight) == (1, 0)


# ── 3. the request path ──────────────────────────────────────────────────────


def _task_manager():
    tm = AsyncMock()
    state = TaskState(task_id="t-1", status=TaskStatus.PENDING, provider="lm-studio", model="m")
    tm.create_task = AsyncMock(return_value=state)
    tm.update_task = AsyncMock(return_value=state)
    tm.get_chunks = AsyncMock(return_value=[])
    tm.append_chunk = AsyncMock()
    return tm


def _app(user_limit: int):
    from text.main import create_app

    seen: list[tuple[int, int, int]] = []
    app_ref: dict = {}

    async def _generate(*args, **kwargs):
        state = app_ref["app"].state
        seen.append(
            (
                state.provider_semaphores[LM_STUDIO_PROVIDER].in_flight,
                live_lane_semaphore(state).in_flight,
                live_lane_context(state).held,
            )
        )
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
    app.state.provider_semaphores = {LM_STUDIO_PROVIDER: ResizableSemaphore(user_limit)}
    app_ref["app"] = app
    return app, seen


#: 4000 ASCII bytes -> 2000 estimated tokens
PROMPT = "x" * 4000


async def _post_live(app):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        return await client.post(
            "/api/v1/generate",
            json={"prompt": PROMPT, "provider": LM_STUDIO_PROVIDER, "model": "m"},
            headers={"X-Hope-Lane": "live"},
        )


async def _hold_live_lane(app, tokens_each: int) -> None:
    """Two other consultations' live flushes, each holding a live permit and its prompt."""
    live = live_lane_semaphore(app.state)
    for _ in range(live.limit):
        await live.acquire()
        live_lane_context(app.state).hold(tokens_each)


def _free_live_lane(app, tokens_each: int) -> None:
    live = live_lane_semaphore(app.state)
    for _ in range(live.limit):
        live.release()
        live_lane_context(app.state).release(tokens_each)


class TestEndpoint:
    @pytest.mark.asyncio
    async def test_a_live_prompt_that_would_overflow_the_live_context_does_not_borrow(self):
        app, seen = _app(user_limit=4)
        app.state.live_lane_queue_timeout_s = 0.05
        live_lane_context(app.state).limit = 10_000
        await _hold_live_lane(app, 4_500)  # 9,000 held; this one would add 2,000
        try:
            resp = await asyncio.wait_for(_post_live(app), timeout=5)
        finally:
            _free_live_lane(app, 4_500)
        assert resp.status_code == 503
        assert "CONCURRENCY_LIMIT" in resp.text
        assert seen == []
        assert app.state.provider_semaphores[LM_STUDIO_PROVIDER].in_flight == 0

    @pytest.mark.asyncio
    async def test_a_live_prompt_that_fits_still_borrows_and_is_released_after(self):
        app, seen = _app(user_limit=4)
        live_lane_context(app.state).limit = 20_000
        await _hold_live_lane(app, 4_500)
        try:
            resp = await asyncio.wait_for(_post_live(app), timeout=5)
        finally:
            _free_live_lane(app, 4_500)
        assert resp.status_code == 200
        assert seen == [(1, 2, 9_000 + 2_000)]
        assert live_lane_context(app.state).held == 0

    @pytest.mark.asyncio
    async def test_a_reserved_live_permit_holds_its_prompt_in_the_ledger(self):
        app, seen = _app(user_limit=4)
        live_lane_context(app.state).limit = (
            1  # smaller than the prompt: the reserve is never gated
        )
        resp = await asyncio.wait_for(_post_live(app), timeout=5)
        assert resp.status_code == 200
        assert seen == [(0, 1, 2_000)]
        assert live_lane_context(app.state).held == 0
