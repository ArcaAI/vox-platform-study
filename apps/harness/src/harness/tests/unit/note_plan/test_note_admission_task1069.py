"""TASK-1069 P-11 — per-worker note admission (``notePlan.parallel.maxConcurrentNotes``).

A note written as G parallel groups holds G of the engine's slots; letting every queued note start
at once spreads the slots thin and every note gets slow. The harness worker therefore admits at most
``maxConcurrentNotes`` notes at a time (0 / unset = no limit, today's behaviour). The wait is bounded
by what the activity can still afford: a note that would otherwise run out of time starts anyway
rather than be cancelled by Temporal.
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from typing import Any

from harness.core.llm_concurrency import note_admission, reset_note_admission
from harness.services.note_plan import admission
from harness.services.note_plan.admission import MAX_CONCURRENT_NOTES_KEY, note_admission_limit


async def test_no_limit_never_waits() -> None:
    reset_note_admission()
    async with note_admission(None) as took, note_admission(0) as took_too:
        assert took is False and took_too is False


async def test_at_most_the_limit_run_at_once() -> None:
    reset_note_admission()
    in_flight = 0
    peak = 0

    async def note() -> None:
        nonlocal in_flight, peak
        async with note_admission(2):
            in_flight += 1
            peak = max(peak, in_flight)
            await asyncio.sleep(0.02)
            in_flight -= 1

    await asyncio.gather(*(note() for _ in range(5)))
    assert peak == 2


async def test_a_wait_the_activity_cannot_afford_starts_the_note_anyway() -> None:
    reset_note_admission()
    async with note_admission(1):
        async with note_admission(1, wait_timeout_s=0.01) as took:
            assert took is False


async def test_the_limit_is_read_from_the_platform_setting(monkeypatch) -> None:
    async def _value(key: str) -> Any:
        assert key == MAX_CONCURRENT_NOTES_KEY
        return values.pop(0)

    values: list[Any] = [3, 0, None, "x", True]
    monkeypatch.setattr(admission, "_platform_setting", _value)
    assert await note_admission_limit() == 3
    assert await note_admission_limit() is None
    assert await note_admission_limit() is None
    assert await note_admission_limit() is None
    assert await note_admission_limit() is None


async def test_the_governed_finalizer_runs_its_plan_inside_the_admission(monkeypatch) -> None:
    from harness.temporal.interpreter.nodes import core
    from harness.tests.unit.note_plan import test_governed_fallback_task1045 as governed

    entered: list[Any] = []

    @asynccontextmanager
    async def _admission(limit: Any, *, wait_timeout_s: Any = None):
        entered.append(limit)
        yield True

    async def _limit() -> int:
        return 2

    monkeypatch.setattr(core, "note_admission", _admission)
    monkeypatch.setattr(core, "note_admission_limit", _limit)
    result, *_ = await governed._run(monkeypatch, chain=[], down=set(), protocol=None)
    assert result.status == "SUCCEEDED", result.reason
    assert entered == [2]


async def test_the_harness_doc_activity_runs_its_plan_inside_the_admission(monkeypatch) -> None:
    from harness.temporal import activities
    from harness.tests.unit.note_plan import test_note_truncation_and_reasoning_task1045 as base

    entered: list[Any] = []

    @asynccontextmanager
    async def _admission(limit: Any, *, wait_timeout_s: Any = None):
        entered.append(limit)
        yield True

    async def _limit() -> int:
        return 1

    monkeypatch.setattr(activities, "note_admission", _admission)
    monkeypatch.setattr(activities, "note_admission_limit", _limit)
    raw = base._raw(base.SINGLE)
    text = base._DocText((base._FULL, "stop"))
    base._wire(monkeypatch, api=base._Api(raw), text=text, cap=base._CapTraj())
    await base._env().run(activities.execute_note_plan, base._input(raw))
    assert entered == [1]
