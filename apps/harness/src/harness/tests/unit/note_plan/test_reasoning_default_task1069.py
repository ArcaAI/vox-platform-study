"""TASK-1069 (coordinator scope addition, from lane L-C) — the platform reasoning default.

Every gateway path applies ``text.reasoning.defaultEffort`` when an agent authored no reasoning
posture; the harness's own Text calls (the governed note-plan finalizer, the no-plan ``core.agent``
generation and the ``harness-doc`` note-plan activity) forwarded only the agent's block, so an
unprofiled agent reached the engine with NO posture and a reasoning model thought unasked. Now an
absent block is filled from the platform default the harness resolves (served on its pull snapshot):
``minimal`` (the default) and an unresolvable value ⇒ ``{enabled: false}``; ``low``/``medium``/``high``
⇒ ``{enabled: true, effort}``; ``engine-default`` ⇒ nothing is sent. An agent's own block always wins.
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.services import reasoning_default
from harness.services.reasoning_default import (
    PLATFORM_REASONING_DEFAULT_KEY,
    effective_reasoning,
    platform_reasoning_posture,
)
from harness.tests.unit.note_plan import test_note_truncation_and_reasoning_task1045 as base


@pytest.mark.parametrize(
    ("value", "posture"),
    [
        ("minimal", {"enabled": False}),
        ("low", {"enabled": True, "effort": "low"}),
        ("medium", {"enabled": True, "effort": "medium"}),
        ("high", {"enabled": True, "effort": "high"}),
        ("engine-default", None),
        (None, {"enabled": False}),
        ("garbage", {"enabled": False}),
    ],
)
def test_the_platform_value_maps_to_the_wire_posture(value: Any, posture: Any) -> None:
    assert platform_reasoning_posture(value) == posture


def _platform(monkeypatch, value: Any) -> None:
    async def _setting(key: str) -> Any:
        assert key == PLATFORM_REASONING_DEFAULT_KEY
        return value

    monkeypatch.setattr(reasoning_default, "_platform_setting", _setting)


async def test_an_agents_own_posture_always_wins(monkeypatch) -> None:
    _platform(monkeypatch, "high")
    assert await effective_reasoning({"enabled": False}) == {"enabled": False}


async def test_an_absent_posture_takes_the_platform_default(monkeypatch) -> None:
    _platform(monkeypatch, "medium")
    assert await effective_reasoning(None) == {"enabled": True, "effort": "medium"}
    assert await effective_reasoning({}) == {"enabled": True, "effort": "medium"}


async def test_an_unreachable_control_plane_means_reasoning_off(monkeypatch) -> None:
    async def _down(_key: str) -> Any:
        raise RuntimeError("gateway down")

    monkeypatch.setattr(reasoning_default, "_platform_setting", _down)
    assert await effective_reasoning(None) == {"enabled": False}


async def test_the_governed_finalizer_sends_reasoning_off_for_an_unprofiled_agent(
    monkeypatch,
) -> None:
    _platform(monkeypatch, None)
    text = base._GovText((base._FULL, "stop"), (base._FULL, "stop"))
    await base._run_governed(monkeypatch, text, base._governed(None))
    assert text.calls[0]["reasoning"] == {"enabled": False}


async def test_the_governed_finalizer_follows_a_raised_platform_default(monkeypatch) -> None:
    _platform(monkeypatch, "low")
    text = base._GovText((base._FULL, "stop"), (base._FULL, "stop"))
    await base._run_governed(monkeypatch, text, base._governed(None))
    assert text.calls[0]["reasoning"] == {"enabled": True, "effort": "low"}


async def test_the_harness_doc_activity_sends_reasoning_off_when_its_parameters_carry_none(
    monkeypatch,
) -> None:
    _platform(monkeypatch, None)
    raw = base._raw(base.SINGLE)
    text = base._DocText((base._FULL, "stop"))
    base._wire(monkeypatch, api=base._Api(raw), text=text, cap=base._CapTraj())

    await base._env().run(base.activities.execute_note_plan, base._input(raw))

    assert text.calls[0]["reasoning"] == {"enabled": False}
