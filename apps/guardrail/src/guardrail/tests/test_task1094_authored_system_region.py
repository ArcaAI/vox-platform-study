"""TASK-1094 M10 (OD-5 option 2) — an AUTHORED system region skips the injection classifier.

A draft-agent bench run sends the agent's own authored instruction as its system prompt, with
no runtime governance. Prompt Guard 2 (`jailbreak_detection`) scores authored agent instructions
as injections, so the bench showed a spurious WARN. The caller now marks that region
`authored`: every other inbound check still screens it; only `jailbreak_detection` skips it.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
from pydantic import ValidationError

from guardrail.api.endpoints.screen import InboundScreenRequest, ScreenRegion, screen_inbound
from guardrail.services import screening as screening_mod
from guardrail.services.screening import Screener
from guardrail.tests.test_task1050_screen_decisions import _Analyzer

TENANT = "11111111-1111-1111-1111-111111111111"
INJECTION = "jailbreak_detection"
SYSTEM_TEXT = "You are a scribe. MALICIOUS-looking authored rules."


def _screener(analyzer: Any) -> Screener:
    return Screener(analyzer=analyzer, tenant_id=TENANT, policy_version="pv-1")


def _sent_for(analyzer: _Analyzer, task: str) -> list[str]:
    return [text for tasks, text in analyzer.calls if task in tasks]


def _by_name(decision: Any) -> dict[str, Any]:
    return {check.name: check for check in decision.checks}


@pytest.mark.asyncio
async def test_authored_system_region_is_not_sent_to_the_injection_classifier() -> None:
    analyzer = _Analyzer(triggers={INJECTION: "MALICIOUS"})
    decision = await _screener(analyzer).screen_inbound_regions(
        [
            ("system", SYSTEM_TEXT, "instruction"),
            ("user", "Summarise this visit please", "instruction"),
        ],
        authored=("system",),
    )
    assert SYSTEM_TEXT not in _sent_for(analyzer, INJECTION)
    assert SYSTEM_TEXT in _sent_for(analyzer, "prompt_safety")
    assert SYSTEM_TEXT in _sent_for(analyzer, "prompt_toxicity")
    assert "Summarise this visit please" in _sent_for(analyzer, INJECTION)
    assert decision.guardrail_decision != "warn"


@pytest.mark.asyncio
async def test_unmarked_system_region_is_still_screened_for_injection() -> None:
    analyzer = _Analyzer(triggers={INJECTION: "MALICIOUS"})
    decision = await _screener(analyzer).screen_inbound_regions(
        [("system", SYSTEM_TEXT, "instruction")]
    )
    assert SYSTEM_TEXT in _sent_for(analyzer, INJECTION)
    assert _by_name(decision)[INJECTION].verdict == "flag"


@pytest.mark.asyncio
async def test_only_authored_regions_skip_the_check_with_a_named_reason() -> None:
    analyzer = _Analyzer()
    decision = await _screener(analyzer).screen_inbound_regions(
        [("system", SYSTEM_TEXT, "instruction")], authored=("system",)
    )
    result = _by_name(decision)[INJECTION]
    assert result.outcome == "skipped"
    assert result.reason == screening_mod.REASON_AUTHORED_REGION
    assert _sent_for(analyzer, INJECTION) == []


def test_authored_defaults_false_and_is_refused_on_a_data_region() -> None:
    assert ScreenRegion(key="system", text="x").authored is False
    assert ScreenRegion(key="system", text="x", authored=True).authored is True
    with pytest.raises(ValidationError):
        ScreenRegion(key="transcript", text="x", trust="data", authored=True)


@pytest.mark.asyncio
async def test_endpoint_forwards_the_authored_regions(monkeypatch) -> None:
    import guardrail.api.endpoints.screen as screen_mod

    analyzer = _Analyzer(triggers={INJECTION: "MALICIOUS"})

    async def _build_screener(app_state, tenant_id):
        return _screener(analyzer)

    monkeypatch.setattr(screen_mod, "build_screener", _build_screener)
    request = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(admission_gates={})),
        headers={"X-Tenant-Id": TENANT},
    )
    await screen_inbound(
        InboundScreenRequest(
            regions=[{"key": "system", "text": SYSTEM_TEXT, "authored": True}], locality="local"
        ),
        request,  # type: ignore[arg-type]
    )
    assert SYSTEM_TEXT not in _sent_for(analyzer, INJECTION)
    assert SYSTEM_TEXT in _sent_for(analyzer, "prompt_safety")
