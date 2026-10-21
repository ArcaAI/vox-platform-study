"""TASK-1086 — ``run.failed`` may carry ``guardrailNotices`` (Python mirror parity).

The same assertions ``packages/async-contract/src/__tests__/run-protocol.run-failed-guardrail.task1086.test.ts``
makes of the TS copy: optional, additive, held to the notice cross-field rules, and nothing else may
ride on the frame.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from harness.temporal.interpreter import run_protocol as rp

_CONTRACTS = Path(__file__).resolve().parents[8] / "tests" / "contracts"
_OVERLAY: dict[str, Any] = json.loads(
    (_CONTRACTS / "guardrail-run-events.fixture.json").read_text(encoding="utf-8")
)
_BLOCKED = next(n for n in _OVERLAY["notices"] if n["type"] == "guardrail.blocked")
_BASE = {
    "status": "FAILED",
    "durationMs": 12,
    "error": {"code": "GUARDRAIL_BLOCKED", "message": rp.run_error_message("GUARDRAIL_BLOCKED")},
}


def _failed(data: dict[str, Any]) -> dict[str, Any]:
    return {
        "seq": 4,
        "runId": "run-1",
        "type": "run.failed",
        "ts": "2026-10-21T10:00:00.000Z",
        "data": data,
    }


def test_run_failed_without_notices_is_still_valid() -> None:
    assert rp.run_event_problems(_failed(dict(_BASE)), run_kind="agent", plane="public") == []


def test_run_failed_accepts_a_valid_blocked_notice() -> None:
    event = _failed({**_BASE, "guardrailNotices": [_BLOCKED]})
    assert rp.run_event_problems(event, run_kind="agent", plane="public") == []


def test_carried_notices_are_held_to_the_cross_field_rules() -> None:
    tampered = {**_BLOCKED, "defaultMessage": "Patient John Doe said something unsafe."}
    problems = rp.run_event_problems(
        _failed({**_BASE, "guardrailNotices": [tampered]}), run_kind="agent", plane="public"
    )
    assert any("data.guardrailNotices[0]" in problem for problem in problems)


def test_any_other_extra_property_is_still_refused() -> None:
    problems = rp.run_event_problems(
        _failed({**_BASE, "findings": ["x"]}), run_kind="agent", plane="public"
    )
    assert any("findings" in problem for problem in problems)
