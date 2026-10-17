"""TASK-1069 S4 — executing a LATENCY-grouped NotePlan.

A plan carrying ``budget.parallel`` was split to cut wall time: its groups run
``parallel.maxParallel`` at once with NO priming call (P-7 — L0 measured that a prime warms one
slot only), and the governed finalizer keys every call on the plan
(``note-plan:{plan_id}:{call_id}[:retry:N][:fallback:i]``) so a retried activity is answered from
Text's cache instead of re-generating.

Hermetic: gateway, Text and the run-event producer are stubbed.
"""

from __future__ import annotations

import asyncio
from typing import Any

from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.models import NotePlanV1
from harness.tests.unit.note_plan import test_governed_fallback_task1045 as governed
from harness.tests.unit.note_plan.test_executor_task1045 import GROUPS, _answer, _raw

LATENCY = {"mode": "latency", "groups": 2, "maxParallel": 2, "kvBudgetTokens": 32768}


def _latency_raw(max_parallel: int = 2) -> dict[str, Any]:
    raw = _raw(GROUPS)
    required = sum(c["promptTokens"] + c["maxTokens"] for c in raw["calls"])
    raw["budget"]["parallel"] = {
        **LATENCY,
        "maxParallel": max_parallel,
        "kvRequiredTokens": required,
    }
    return raw


def _three_group_raw(max_parallel: int) -> dict[str, Any]:
    raw = _latency_raw(max_parallel)
    first, second = raw["calls"]
    raw["calls"] = [
        {**first, "callId": "g1", "sectionKeys": ["subjective"]},
        {**first, "callId": "g2", "sectionKeys": ["objective"], "directive": "Write objective."},
        {**second, "callId": "g3"},
    ]
    raw["budget"]["parallel"]["groups"] = 3
    return raw


async def test_a_latency_plan_is_never_primed_every_group_starts_at_once() -> None:
    plan = NotePlanV1.model_validate(_latency_raw())
    in_flight = 0
    peak = 0
    both = asyncio.Event()

    async def generate(request: NoteCallRequest) -> NoteCallResult:
        nonlocal in_flight, peak
        in_flight += 1
        peak = max(peak, in_flight)
        if in_flight == 2:
            both.set()
        # A primed plan would run g1 ALONE first and this would time out.
        await asyncio.wait_for(both.wait(), timeout=2)
        in_flight -= 1
        return NoteCallResult(content=_answer(list(request.section_keys)), stats={})

    await execute_plan(
        plan, system=None, user_prefix="P", generate=generate, prime_shared_prefix=True
    )
    assert peak == 2


async def test_a_capacity_plan_is_still_primed() -> None:
    plan = NotePlanV1.model_validate(_raw(GROUPS))
    order: list[tuple[str, str]] = []

    async def generate(request: NoteCallRequest) -> NoteCallResult:
        order.append(("start", request.call_id))
        await asyncio.sleep(0.01)
        order.append(("end", request.call_id))
        return NoteCallResult(content=_answer(list(request.section_keys)), stats={})

    await execute_plan(
        plan, system=None, user_prefix="P", generate=generate, prime_shared_prefix=True
    )
    assert order[:2] == [("start", "g1"), ("end", "g1")]


async def test_a_latency_plan_runs_at_most_max_parallel_groups_at_once() -> None:
    plan = NotePlanV1.model_validate(_three_group_raw(max_parallel=2))
    in_flight = 0
    peak = 0

    async def generate(request: NoteCallRequest) -> NoteCallResult:
        nonlocal in_flight, peak
        in_flight += 1
        peak = max(peak, in_flight)
        await asyncio.sleep(0.02)
        in_flight -= 1
        return NoteCallResult(content=_answer(list(request.section_keys)), stats={})

    await execute_plan(plan, system=None, user_prefix="P", generate=generate)
    assert peak == 2


# ---------------------------------------------------------------------------------------------
# The governed finalizer keys each call on the plan
# ---------------------------------------------------------------------------------------------


async def test_the_governed_finalizer_sends_a_per_call_idempotency_key(monkeypatch) -> None:
    result, text, _producer, _cap, _persisted = await governed._run(
        monkeypatch, chain=[], down=set(), protocol=None
    )
    assert result.status == "SUCCEEDED", result.reason
    plan_id = _raw(GROUPS)["planId"]
    assert sorted(c["idempotency_key"] for c in text.calls) == [
        f"note-plan:{plan_id}:g1",
        f"note-plan:{plan_id}:g2",
    ]


async def test_a_fallback_candidate_gets_its_own_key(monkeypatch) -> None:
    result, text, _producer, _cap, _persisted = await governed._run(
        monkeypatch, chain=[governed._SAME_MODEL], down={"lmstudio"}, protocol=None
    )
    assert result.status == "SUCCEEDED", result.reason
    plan_id = _raw(GROUPS)["planId"]
    keys = sorted(c["idempotency_key"] for c in text.calls)
    assert f"note-plan:{plan_id}:g1:fallback:1" in keys
    assert f"note-plan:{plan_id}:g1" in keys
