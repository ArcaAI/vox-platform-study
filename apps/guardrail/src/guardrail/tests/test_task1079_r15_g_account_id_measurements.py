"""TASK-1079 r15-G — a clinical quantity is not an account identifier.

The round-15 final note drew a `pii_leak / sensitive_account_id` warning although nothing in a
clinical note that reads like a measurement can be an account. Exact identifiers stay flagged.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
import structlog
from structlog.testing import capture_logs

from guardrail.services import screening
from guardrail.services.screening import Screener

TENANT = "11111111-1111-1111-1111-111111111111"


class _Analyzer:
    def __init__(self, fragment: str, label: str) -> None:
        self.fragment, self.label = fragment, label

    async def classify_tasks(self, task_names: Any, text: str) -> dict[str, Any]:
        return dict.fromkeys(task_names, "benign")

    async def extract_pii_entities(self, text: str) -> list[Any]:
        start = text.index(self.fragment)
        return [
            SimpleNamespace(
                label=self.label, start=start, end=start + len(self.fragment), score=0.8
            )
        ]

    def model_for(self, check: str) -> str:
        return "pii-model"


async def _verdict(fragment: str, label: str = "sensitive_account_id") -> str | None:
    screener = Screener(analyzer=_Analyzer(fragment, label), tenant_id=TENANT)
    decision = await screener.screen_outbound(
        f"Plan: {fragment}.", source_context="unrelated transcript"
    )
    return next(c for c in decision.checks if c.name == "pii_leak").verdict


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "fragment",
    ["140/90 mmHg", "HbA1c 7.2%", "500 mg", "5.4 mmol/L", "72 bpm", "10 units", "126 mg/dL"],
)
async def test_a_clinical_quantity_is_not_an_account_id(fragment: str) -> None:
    assert await _verdict(fragment) != "flag"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "fragment", ["4532015112830366", "ACC-00123456", "IBAN GB82WEST12345698765432", "123456789 mg"]
)
async def test_a_real_identifier_still_flags(fragment: str) -> None:
    assert await _verdict(fragment) == "flag"


@pytest.mark.asyncio
async def test_a_quantity_under_another_label_is_unchanged() -> None:
    assert await _verdict("500 mg", "phone_number") == "flag"


@pytest.mark.asyncio
async def test_a_flag_logs_offsets_and_shape_never_the_fragment() -> None:
    saved = screening.logger
    # reset_defaults() wipes the PROCESS-wide structlog config that hope_obs set up once
    # (its configure is idempotent and will not redo it), which silently emptied the
    # request.complete capture in test_task987_observability. Put the same config back.
    saved_config = structlog.get_config()
    structlog.reset_defaults()
    screening.logger = structlog.get_logger("x")
    try:
        with capture_logs() as logs:
            assert await _verdict("ACC-00123456") == "flag"
    finally:
        screening.logger = saved
        structlog.configure(**saved_config)
    flagged = [e for e in logs if e["event"] == "guardrail.pii_leak.flagged"]
    assert len(flagged) == 1
    assert flagged[0]["label"] == "sensitive_account_id"
    assert flagged[0]["fragment_chars"] == 12 and "start" in flagged[0]
    assert "ACC-00123456" not in repr(logs)
