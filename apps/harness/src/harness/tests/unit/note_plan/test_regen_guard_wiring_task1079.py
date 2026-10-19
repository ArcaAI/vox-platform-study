"""Both note-plan lanes run the regression guard on a SUPERSEDING run only (TASK-1079 N2-C).

The governed ``core.agent`` finalizer (``payload.superseding``) and the harness-doc lane
(``vary_sampling``) pass the envelope's ``previousSections`` to the executor. A regenerate whose
group dropped grounded content the previous version stated gets the one repair, and that repair
samples at the AGENT's own temperature: the floor exists so a regenerate can differ, a repair
exists to put back what it lost. A first run, and a harness-doc retry that carries clinical-safety
feedback (the sensors asked for a change), are never guarded. Every text call is a mock.
"""

from __future__ import annotations

import json
from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.models import NotePlanV1
from harness.temporal.models import RegenFeedback, RegenFinding
from harness.tests.unit.note_plan.test_executor_task1045 import (
    _GOV_CONSULTATION,
    _GOV_TENANT,
    GROUPS,
    _answer,
    _Api,
    _CapTraj,
    _env,
    _raw,
    _Text,
    _wire,
    activities,
)
from harness.tests.unit.note_plan.test_executor_task1045 import _input as _doc_input
from harness.tests.unit.note_plan.test_finalizer_plan_from_handoff_task1045 import _GovApi, _input

#: The previous version's Plan stated the telephone follow-up of the home reading (grounded in
#: the uploaded audio [A1]); the regenerate's Plan group drops it.
PREVIOUS = [
    {
        "key": "plan",
        "content": (
            "Start amlodipine 5 mg once daily [S420]. "
            "Telephone follow-up of the home blood pressure [A1]."
        ),
    }
]
RESTORED = (
    "Start amlodipine 5 mg once daily [S420]. Telephone follow-up of the home blood pressure [A1]."
)
#: Every repair directive ends with its fenced review block.
REPAIR_END = "<<<END_EXTERNAL_DATA>>>"


def _floor(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None  # unset ⇒ the descriptor default, 0.15

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


def _text(plan: NotePlanV1) -> _Text:
    return _Text(
        script={
            plan.calls[0].directive: [_answer(["subjective", "objective"])],
            plan.calls[1].directive: [_answer(["assessment", "plan"])],
            REPAIR_END: [json.dumps({"plan": RESTORED})],
        }
    )


# --- the governed finalizer ---------------------------------------------------------------------


async def _governed(monkeypatch: pytest.MonkeyPatch, *, superseding: bool) -> tuple[_Text, Any]:
    from harness.temporal.interpreter.nodes import core

    raw = _raw(GROUPS)
    raw["tenantId"] = _GOV_TENANT
    raw["consultationId"] = _GOV_CONSULTATION
    text = _text(NotePlanV1.model_validate(raw))
    envelope = {"plan": raw, "preservedSections": [], "previousSections": PREVIOUS}

    async def _persist_draft(_payload: Any) -> Any:
        from harness.services.api_client import DraftResponse

        return DraftResponse(context_item_id="ctx-1", version_number=2)

    monkeypatch.setattr(core, "_api_client", lambda _s: _GovApi(envelope))
    monkeypatch.setattr(core, "_text_client", lambda _s: text)
    monkeypatch.setattr(activities, "_trajectory_api_client", lambda _s: _CapTraj())
    monkeypatch.setattr(activities, "persist_draft", _persist_draft)

    ref = {"consultationId": _GOV_CONSULTATION, "mode": "final", "planId": raw["planId"]}
    seeded = {"text": "", "note_plan_ref": ref}
    payload = _input(bound={"in": ""}, nodes={"n_summary_new": seeded, "n_summary_revisit": seeded})
    if superseding:
        payload = payload.model_copy(update={"superseding": True})
    result = await _env().run(core.interpreter_core_agent, payload)
    assert result.status == "SUCCEEDED", result.reason
    return text, result


async def test_a_governed_regenerate_repairs_what_it_dropped_at_the_agent_temperature(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _floor(monkeypatch)
    text, result = await _governed(monkeypatch, superseding=True)

    assert [call["temperature"] for call in text.calls] == [0.15, 0.15, 0]
    assert text.calls[2]["prompt"].endswith(REPAIR_END)
    assert "Telephone follow-up" in result.output["data"]["case_note"]


async def test_a_governed_first_run_is_never_compared(monkeypatch: pytest.MonkeyPatch) -> None:
    _floor(monkeypatch)
    text, result = await _governed(monkeypatch, superseding=False)

    assert [call["temperature"] for call in text.calls] == [0, 0]
    assert "Telephone follow-up" not in result.output["data"]["case_note"]


# --- the harness-doc lane -----------------------------------------------------------------------


async def _doc(monkeypatch: pytest.MonkeyPatch, **update: Any) -> _Text:
    raw = _raw(GROUPS)
    text = _text(NotePlanV1.model_validate(raw))
    envelope = {"plan": raw, "preservedSections": [], "previousSections": PREVIOUS}
    _wire(monkeypatch, api=_Api(envelope), text=text, cap=_CapTraj())
    payload = _doc_input(raw).model_copy(update=update)
    await _env().run(activities.execute_note_plan, payload)
    return text


async def test_a_harness_doc_regenerate_repairs_what_it_dropped(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _floor(monkeypatch)
    text = await _doc(monkeypatch, vary_sampling=True)

    assert [call["temperature"] for call in text.calls] == [0.15, 0.15, 0]


async def test_a_harness_doc_first_run_is_never_compared(monkeypatch: pytest.MonkeyPatch) -> None:
    _floor(monkeypatch)
    text = await _doc(monkeypatch, vary_sampling=False)

    assert len(text.calls) == 2


async def test_a_retry_carrying_safety_feedback_is_never_compared(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _floor(monkeypatch)
    feedback = RegenFeedback(
        findings=[RegenFinding(sensor="lexical", expected_fix="Remove the unsupported claim.")]
    )
    text = await _doc(monkeypatch, vary_sampling=True, regen_feedback=feedback)

    assert len(text.calls) == 2
