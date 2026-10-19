"""TASK-1079 N2-A — the regenerate top-p ceiling ``notePlan.regenerate.topP``.

e2e r8: at the regenerate temperature floor the small local model varied the note's CONTENT — a
greeting under Patient Education, LaTeX, a section written "Not discussed". A top-p ceiling cuts the
low-probability tail those tokens come from while the floor still lets the wording differ. The key is
configuration (``global-kv``, platform admin). TASK-1079 R2 (owner-approved): the default is 0.8, and
the harness mirrors it — unset, malformed or unreadable reads the default, like the temperature
floor; an explicit 1 turns the ceiling off.

A superseding run's SECTION calls are capped; its repair and every first run are untouched.
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.models import NotePlanV1
from harness.tests.unit.note_plan.test_executor_task1045 import (
    GROUPS,
    _answer,
    _Api,
    _CapTraj,
    _env,
    _input,
    _raw,
    _Text,
    _wire,
    activities,
)


def _settings(monkeypatch: pytest.MonkeyPatch, **values: Any) -> None:
    by_key = {
        regen_sampling.REGENERATE_TEMPERATURE_FLOOR_KEY: values.get("floor"),
        regen_sampling.REGENERATE_TOP_P_KEY: values.get("top_p"),
    }

    async def _setting(key: str) -> Any:
        return by_key[key]

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


def test_the_key_and_default_mirror_the_descriptor() -> None:
    assert regen_sampling.REGENERATE_TOP_P_KEY == "notePlan.regenerate.topP"
    assert regen_sampling.DEFAULT_REGENERATE_TOP_P == 0.8


async def test_unset_caps_at_the_default_ceiling(monkeypatch: pytest.MonkeyPatch) -> None:
    _settings(monkeypatch)
    assert await regen_sampling.regenerate_top_p(None) == 0.8
    assert await regen_sampling.regenerate_top_p(0.9) == 0.8
    assert await regen_sampling.regenerate_top_p(0.5) == 0.5


async def test_an_explicit_one_turns_the_ceiling_off(monkeypatch: pytest.MonkeyPatch) -> None:
    _settings(monkeypatch, top_p=1)
    assert await regen_sampling.regenerate_top_p(None) is None
    assert await regen_sampling.regenerate_top_p(0.9) == 0.9


async def test_a_ceiling_caps_a_higher_or_absent_top_p_and_keeps_a_lower_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _settings(monkeypatch, top_p=0.8)
    assert await regen_sampling.regenerate_top_p(None) == 0.8
    assert await regen_sampling.regenerate_top_p(0.95) == 0.8
    assert await regen_sampling.regenerate_top_p(0.5) == 0.5


@pytest.mark.parametrize("value", ["0.7", True, 0, -1, 1.5])
async def test_a_malformed_ceiling_reads_the_default(
    monkeypatch: pytest.MonkeyPatch, value: Any
) -> None:
    _settings(monkeypatch, top_p=value)
    assert await regen_sampling.regenerate_top_p(None) == 0.8


async def test_an_unreadable_control_plane_reads_the_default(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def _down(_key: str) -> Any:
        raise RuntimeError("control plane down")

    monkeypatch.setattr(regen_sampling, "_platform_setting", _down)
    assert await regen_sampling.regenerate_top_p(0.9) == 0.8


async def _top_ps(monkeypatch: pytest.MonkeyPatch, *, vary: bool) -> list[Any]:
    raw = _raw(GROUPS)
    plan = NotePlanV1.model_validate(raw)
    text = _Text(
        script={
            plan.calls[0].directive: [_answer(["subjective", "objective"])],
            plan.calls[1].directive: [_answer(["assessment", "plan"])],
        }
    )
    _wire(monkeypatch, api=_Api(raw), text=text, cap=_CapTraj())
    payload = _input(raw).model_copy(update={"vary_sampling": vary})
    await _env().run(activities.execute_note_plan, payload)
    return [call["top_p"] for call in text.calls]


async def test_a_harness_doc_regenerate_sends_the_ceiling(monkeypatch: pytest.MonkeyPatch) -> None:
    _settings(monkeypatch, top_p=0.8)
    assert await _top_ps(monkeypatch, vary=True) == [0.8, 0.8]


async def test_a_harness_doc_first_run_is_untouched(monkeypatch: pytest.MonkeyPatch) -> None:
    _settings(monkeypatch, top_p=0.8)
    assert await _top_ps(monkeypatch, vary=False) == [None, None]


async def test_the_governed_finalizer_caps_section_calls_but_not_the_repair(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from harness.tests.unit.note_plan.test_regen_guard_wiring_task1079 import _governed

    _settings(monkeypatch, top_p=0.8)
    text, _ = await _governed(monkeypatch, superseding=True)
    assert [call["top_p"] for call in text.calls] == [0.8, 0.8, None]


async def test_the_governed_first_run_is_untouched(monkeypatch: pytest.MonkeyPatch) -> None:
    from harness.tests.unit.note_plan.test_regen_guard_wiring_task1079 import _governed

    _settings(monkeypatch, top_p=0.8)
    text, _ = await _governed(monkeypatch, superseding=False)
    assert [call["top_p"] for call in text.calls] == [None, None]
