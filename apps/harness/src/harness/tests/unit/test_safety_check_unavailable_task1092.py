"""TASK-1092 D1 — a note plan the gateway refused with ``SAFETY_CHECK_UNAVAILABLE``.

The gateway now ends a live handoff whose note plan could not be composed because the guardrail
judge was unavailable for longer than the governed bound: the handoff answers ``ended`` (so the
walk's poll loop stops waiting — it no longer runs to ``LIVE_HANDOFF_MAX_WAIT_SECONDS``) and hands
the note node ``note_plan_error: SAFETY_CHECK_UNAVAILABLE``. The finalizer must write nothing,
degrade with THAT code and report the failed note, so the run ends FAILED rather than RUNNING and
the consultation keeps the named reason. No workflow change: this rides the existing
``note_plan_error`` path (TASK-1045).
"""

from __future__ import annotations

from harness.temporal.interpreter.models import LiveOutputsResult
from harness.tests.unit.note_plan.test_executor_task1045 import _GOV_CONSULTATION, GROUPS, _raw
from harness.tests.unit.note_plan.test_finalizer_degrade_reports_task1045 import _ReportingApi, _run


def test_the_handoff_answer_with_the_error_ends_the_wait() -> None:
    answer = LiveOutputsResult.model_validate(
        {
            "ended": True,
            "outputs": {"n_summary": {"text": "", "note_plan_error": "SAFETY_CHECK_UNAVAILABLE"}},
            "context": {},
        }
    )
    assert answer.ended is True
    assert answer.outputs["n_summary"]["note_plan_error"] == "SAFETY_CHECK_UNAVAILABLE"


async def test_the_finalizer_degrades_with_the_code_and_reports_the_failed_note(
    monkeypatch,
) -> None:
    api = _ReportingApi(_raw(GROUPS))

    result = await _run(
        monkeypatch,
        api,
        bound={"in": [{"text": "", "note_plan_error": "SAFETY_CHECK_UNAVAILABLE"}]},
    )

    assert result.status == "DEGRADED"
    assert "SAFETY_CHECK_UNAVAILABLE" in (result.reason or "")
    [report] = api.progress
    assert report["consultation_id"] == _GOV_CONSULTATION
    assert report["stage"] == "failed"
    assert "SAFETY_CHECK_UNAVAILABLE" in report["label"]
