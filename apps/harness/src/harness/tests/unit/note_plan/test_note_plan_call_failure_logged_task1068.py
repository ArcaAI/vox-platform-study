"""TASK-1068 H1 — a failed NotePlan call is LOGGED with its cause.

On the dev cluster (2026-10-14) the first note of a consultation degraded with
``note_plan_call_failed: note plan call(s) failed: ['c1']`` and nothing in Loki said why: the
call's error lived only on the in-memory ``NoteCallRecord``. The cause was the harness Text
client's 120 s read timeout firing on a generation the shared model finished at 135 s (a
``TextServiceError`` with ``after_send=True``). The failure must leave one structured line per
failed call naming that cause.

Hermetic: gateway, Text and the run-event producer are stubbed (the governed-fallback harness).
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from structlog.testing import capture_logs
from temporalio.exceptions import ApplicationError

from harness.services.note_plan.executor import (
    NoteCallRecord,
    NoteCallRequest,
    NoteOutputTruncated,
    failed_call_log_fields,
)
from harness.services.note_plan.fallback import PlanAttempt
from harness.services.text_client import TextServiceError
from harness.tests.unit.note_plan import test_executor_followups_task1045 as followups
from harness.tests.unit.note_plan import test_governed_fallback_task1045 as governed

_LOST = "text generate failed (response lost after dispatch): ReadTimeout"


def _record(error: BaseException | None, *, call_id: str = "c1") -> NoteCallRecord:
    started = datetime(2026, 10, 14, 8, 39, 45, tzinfo=UTC)
    return NoteCallRecord(
        request=NoteCallRequest(
            call_id=call_id,
            call_index=1,
            section_keys=("plan",),
            system=None,
            user="u",
            max_tokens=900,
        ),
        started_at=started,
        ended_at=started + timedelta(seconds=120),
        error=error,
        attempt=PlanAttempt(provider="lmstudio", model="gemma-4-e2b-it-qat"),
    )


def test_a_failed_call_is_described_by_its_cause_and_timing() -> None:
    ok = _record(None, call_id="c2")
    lost = _record(TextServiceError(_LOST, after_send=True))

    [fields] = failed_call_log_fields([lost, ok])

    assert fields["call_id"] == "c1"
    assert fields["error_type"] == "TextServiceError"
    assert fields["error"] == _LOST
    assert fields["after_send"] is True
    assert fields["duration_ms"] == 120_000
    assert (fields["provider"], fields["model"]) == ("lmstudio", "gemma-4-e2b-it-qat")
    assert fields["max_tokens"] == 900
    assert fields["lost_legs"] == 0


def test_an_unknown_exception_logs_its_type_but_never_its_message() -> None:
    # A foreign exception's text is not ours to vouch for (it may quote model output): the type
    # names the cause, the message stays out of the log.
    [fields] = failed_call_log_fields([_record(RuntimeError("patient said …"))])

    assert fields["error_type"] == "RuntimeError"
    assert "error" not in fields
    assert fields["after_send"] is False


def test_a_cut_off_call_keeps_its_own_message() -> None:
    [fields] = failed_call_log_fields([_record(NoteOutputTruncated("cut off at 900 tokens"))])

    assert (fields["error_type"], fields["error"]) == (
        "NoteOutputTruncated",
        "cut off at 900 tokens",
    )


class _LostText(governed._Text):
    """Every call on a ``down`` provider is lost after dispatch, like a 120 s read timeout."""

    async def generate(self, **kwargs: Any):  # type: ignore[override]
        if kwargs["provider"] in self.down:
            self.calls.append(kwargs)
            raise TextServiceError(_LOST, after_send=True)
        return await super().generate(**kwargs)


async def test_the_governed_finalizer_logs_each_failed_call_with_its_cause(monkeypatch) -> None:
    monkeypatch.setattr(governed, "_Text", _LostText)

    with capture_logs() as events:
        result, _text, _producer, _cap, persisted = await governed._run(
            monkeypatch, chain=[], down={"lmstudio"}, protocol=None
        )

    assert result.status == "DEGRADED"
    assert "note_plan_call_failed" in (result.reason or "")
    assert persisted == []
    failed = [e for e in events if e["event"] == "harness.note_plan.call_failed"]
    assert failed, "a failed plan call must leave a log line naming its cause"
    first = failed[0]
    assert first["log_level"] == "warning"
    assert first["code"] == "note_plan_call_failed"
    assert first["error_type"] == "TextServiceError"
    assert first["after_send"] is True
    assert first["error"] == _LOST
    assert first["run_id"] == "run-1"
    assert first["node_id"] == "n_finalize"
    assert first["plan_id"]
    assert first["call_id"]


class _LostDocText(followups._Text):
    async def generate(self, **kwargs: Any):  # type: ignore[override]
        if kwargs["provider"] in self.down:
            self.calls.append(kwargs)
            raise TextServiceError(_LOST, after_send=True)
        return await super().generate(**kwargs)


async def test_the_harness_doc_activity_logs_each_failed_call_with_its_cause(monkeypatch) -> None:
    raw = followups._raw()
    text = _LostDocText(down={raw["model"]["provider"], "lmstudio", "lm-studio"})
    followups._wire(monkeypatch, raw=raw, text=text, cap=followups._CapTraj())

    with capture_logs() as events, pytest.raises(ApplicationError) as excinfo:
        await followups._env().run(
            followups.activities.execute_note_plan, followups._input(raw, None)
        )

    assert excinfo.value.type == "TextResponseLost"
    failed = [e for e in events if e["event"] == "harness.note_plan.call_failed"]
    assert failed, "a failed plan call must leave a log line naming its cause"
    assert failed[0]["log_level"] == "warning"
    assert failed[0]["error_type"] == "TextServiceError"
    assert failed[0]["after_send"] is True
    assert failed[0]["plan_id"] == raw["planId"]
