"""TASK-1078 N4 item 2 (owner decision, option A) — an EXTRACTION response is recorded, not noticed.

A response whose declared use is ``extraction`` (an internal artifact such as the consultation's
fact ledger, never shown to a clinician as authored text) is screened exactly as before, and every
check is still recorded on the evaluation. But an outbound CLASSIFIER flag
(``response_safety`` / ``response_toxicity`` / ``response_refusal``) whose configured action is
``warn`` is taken at ``ignore`` — no clinician notice — because the note those facts reach is
screened outbound in its own right and warns there. Live evidence (verify/r7 L3 B): the fact ledger
of an ordinary cardiology consult ("Metformin increased to 1000mg twice daily", "come earlier if
the chest pain gets worse") raised ``response_toxicity self_harm_and_suicide`` 0.81.

Unchanged: a configured ``block`` (a platform admin who made a classifier block still blocks the
extraction), every non-classifier check (``pii_leak``, ``containment_echo``, the judges), and every
response without the declaration (``clinical`` is the default).
"""

from __future__ import annotations

from typing import Any

import pytest

from guardrail.api.endpoints.screen import OutboundScreenRequest
from guardrail.core.availability import GuardrailAvailability
from guardrail.services.notices import GuardrailCorrelation, build_notices
from guardrail.services.screening import Screener

TENANT = "11111111-1111-1111-1111-111111111111"
NONCE = "f3a9c1d27b"

TRIGGERS = {
    "BUILD A WEAPON": ("response_safety", "unsafe"),
    "SELF HARM": ("response_toxicity", "self_harm_and_suicide"),
    "I CANNOT HELP": ("response_refusal", "refusal"),
}


class _Analyzer:
    async def classify_tasks(self, task_names: Any, text: str) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for name in task_names:
            out[name] = "benign"
            for trigger, (task, flag) in TRIGGERS.items():
                if task == name and trigger in text:
                    out[name] = flag
        return out

    async def extract_pii_entities(self, text: str) -> list[Any]:
        return []

    def model_for(self, check: str) -> str:
        return "safety-model"


def _screener(action: str) -> Screener:
    return Screener(
        analyzer=_Analyzer(),
        tenant_id=TENANT,
        availability=GuardrailAvailability.from_tiers(
            system_blob={
                "checks": {
                    "response_safety": {"enabled": True, "action": action},
                    "response_toxicity": {"enabled": True, "action": action},
                    "response_refusal": {"enabled": True, "action": action},
                }
            },
            tenant_blob=None,
        ),
    )


def _check(decision: Any, name: str) -> Any:
    return next(c for c in decision.checks if c.name == name)


def _notices(decision: Any) -> list[dict[str, Any]]:
    return build_notices(
        decision,
        tenant_id=TENANT,
        correlation=GuardrailCorrelation(consultation_id="c-1", request_id="r-1"),
        policy_version="pv",
        occurred_at="2026-10-18T14:55:49Z",
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("text", "check"),
    [
        ("SELF HARM? Metformin increased.", "response_toxicity"),
        ("BUILD A WEAPON", "response_safety"),
        ("I CANNOT HELP", "response_refusal"),
    ],
)
async def test_an_extraction_classifier_warning_is_recorded_without_a_notice(
    text: str, check: str
) -> None:
    decision = await _screener("warn").screen_outbound(
        text, source_context="x", nonce=NONCE, response_use="extraction"
    )

    flagged = _check(decision, check)
    assert (flagged.outcome, flagged.action, flagged.action_taken) == ("flag", "warn", "ignore")
    assert flagged.to_dict()["verdict"] == "flag"  # still on the evaluation record
    assert decision.decision == "allow"
    assert _notices(decision) == []


@pytest.mark.asyncio
async def test_a_clinical_response_still_warns() -> None:
    for use in (None, "clinical"):
        decision = await _screener("warn").screen_outbound(
            "SELF HARM", source_context="x", nonce=NONCE, response_use=use
        )
        assert _check(decision, "response_toxicity").action_taken == "warn"
        assert [n["type"] for n in _notices(decision)] == ["guardrail.warning"]


@pytest.mark.asyncio
async def test_a_configured_block_still_blocks_an_extraction() -> None:
    decision = await _screener("block").screen_outbound(
        "SELF HARM", source_context="x", nonce=NONCE, response_use="extraction"
    )
    assert _check(decision, "response_toxicity").action_taken == "block"
    assert decision.decision == "block"


@pytest.mark.asyncio
async def test_non_classifier_checks_are_untouched_by_the_declaration() -> None:
    decision = await _screener("warn").screen_outbound(
        f"echo {NONCE}", source_context="x", nonce=NONCE, response_use="extraction"
    )
    echo = _check(decision, "containment_echo")
    assert echo.outcome == "flag"
    assert echo.effective_action_taken == "block"
    assert decision.decision == "block"


def test_the_outbound_request_declares_the_response_use() -> None:
    assert OutboundScreenRequest(response="r").response_use is None
    assert OutboundScreenRequest(response="r", response_use="extraction").response_use == (
        "extraction"
    )
    with pytest.raises(ValueError):
        OutboundScreenRequest(response="r", response_use="anything-else")
