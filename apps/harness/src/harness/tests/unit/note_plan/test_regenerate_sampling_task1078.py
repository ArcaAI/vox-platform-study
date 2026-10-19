"""TASK-1078 (owner-approved) — a regenerate must be able to produce a different note.

e2e r7 L3: Regenerate ran a real model call, but the local model at temperature 0 reproduced v1
byte-identically, so the clinician saw "The note is unchanged" every time. A SUPERSEDING run
(``supersede: true`` on the harness-doc start — the gateway's regenerate / re-finalise) now samples
at no less than the platform floor ``notePlan.regenerate.temperatureFloor``; a first run is
unchanged. The floor is configuration: unset ⇒ the descriptor's default, 0 ⇒ the variation is off.
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.models import NotePlanV1
from harness.temporal import activities
from harness.temporal.models import HarnessDocWorkflowInput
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
)


def _floor(monkeypatch, value: Any) -> None:  # type: ignore[no-untyped-def]
    async def _setting(key: str) -> Any:
        assert key == regen_sampling.REGENERATE_TEMPERATURE_FLOOR_KEY
        return value

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


async def _temperatures(monkeypatch, *, vary: bool, temperature: Any = 0) -> list[Any]:  # type: ignore[no-untyped-def]
    raw = _raw(GROUPS)
    plan = NotePlanV1.model_validate(raw)
    text = _Text(
        script={
            plan.calls[0].directive: [_answer(["subjective", "objective"])],
            plan.calls[1].directive: [_answer(["assessment", "plan"])],
        }
    )
    _wire(monkeypatch, api=_Api(raw), text=text, cap=_CapTraj())
    payload = _input(raw).model_copy(
        update={"vary_sampling": vary, "hyperparameters": {"temperature": temperature}}
    )
    await _env().run(activities.execute_note_plan, payload)
    return [call["temperature"] for call in text.calls]


async def test_a_superseding_run_samples_at_the_default_floor_when_the_setting_is_unset(
    monkeypatch,
) -> None:
    _floor(monkeypatch, None)
    temps = await _temperatures(monkeypatch, vary=True)
    assert temps and all(t == regen_sampling.DEFAULT_REGENERATE_TEMPERATURE_FLOOR for t in temps)
    # TASK-1079 R1 (owner-approved) — the default floor is 0.15 (was 0.3).
    assert regen_sampling.DEFAULT_REGENERATE_TEMPERATURE_FLOOR == 0.15


async def test_a_first_run_keeps_the_assembled_temperature(monkeypatch) -> None:
    _floor(monkeypatch, 0.5)
    assert await _temperatures(monkeypatch, vary=False) == [0, 0]


async def test_the_configured_floor_applies_and_a_higher_temperature_is_kept(monkeypatch) -> None:
    _floor(monkeypatch, 0.5)
    assert await _temperatures(monkeypatch, vary=True) == [0.5, 0.5]
    assert await _temperatures(monkeypatch, vary=True, temperature=0.7) == [0.7, 0.7]


async def test_a_zero_floor_turns_the_variation_off(monkeypatch) -> None:
    _floor(monkeypatch, 0)
    assert await _temperatures(monkeypatch, vary=True) == [0, 0]


@pytest.mark.parametrize("value", ["hot", True, -1, 5])
async def test_a_malformed_floor_falls_back_to_the_default(monkeypatch, value: Any) -> None:
    _floor(monkeypatch, value)
    assert await regen_sampling.regenerate_temperature(0) == 0.15


async def test_an_unreadable_control_plane_falls_back_to_the_default(monkeypatch) -> None:
    async def _down(key: str) -> Any:
        raise RuntimeError("control plane down")

    monkeypatch.setattr(regen_sampling, "_platform_setting", _down)
    assert await regen_sampling.regenerate_temperature(None) == 0.15


def test_the_start_payload_carries_superseding_and_old_payloads_read_false() -> None:
    base = {"consultation_id": "c1", "tenant_id": "t1"}
    assert HarnessDocWorkflowInput.model_validate(base).superseding is False
    assert HarnessDocWorkflowInput.model_validate({**base, "superseding": True}).superseding
