"""TASK-1078 N4 item 2 — the declared ``response_use`` rides from ``/generate`` to the outbound screen.

The gateway declares an internal extraction (the fact ledger) with ``response_use: "extraction"``;
guardrail then records an outbound classifier ``warn`` without a clinician notice. This side only
carries the declaration — through the real :class:`ExternalGuardrailClient` — and never invents it.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from text.core.guardrail_posture import GuardrailPosture
from text.core.locality import LOCAL
from text.models.requests import GenerateRequest
from text.services import guardrail_notices as gn
from text.services.external_guardrail import ExternalGuardrailClient
from text.services.output_gate import gate_completion

_REGIONS = [{"key": "input", "text": "Metformin increased to 1000mg twice daily."}]


class _Resp:
    def __init__(self, payload: dict[str, Any]) -> None:
        self._payload = payload

    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict[str, Any]:
        return self._payload


class _Http:
    def __init__(self) -> None:
        self.bodies: list[dict[str, Any]] = []

    async def post(self, url, json=None, headers=None, timeout=None):  # noqa: ANN001
        self.bodies.append(json)
        return _Resp({"decision": "allow", "reasons": [], "screened_regions": ["input"]})


@pytest.fixture(autouse=True)
def _no_correlation():
    token = gn.bind_guardrail_correlation({})
    yield
    gn.reset_guardrail_correlation(token)


async def _sent(response_use: str | None) -> dict[str, Any]:
    http = _Http()
    state = SimpleNamespace(guardrail_posture=GuardrailPosture(retry_backoff_ms=0), redis=None)
    client = ExternalGuardrailClient(
        base_url="http://g", http_client=http, service_token="s", app_state=state
    )
    await gate_completion(
        client,
        completion='{"facts": []}',
        source_regions=_REGIONS,
        tenant_id="t",
        tenant_policy=None,
        app_state=None,
        where="test",
        locality=LOCAL,
        response_use=response_use,
    )
    return http.bodies[0]


async def test_an_extraction_declaration_reaches_the_outbound_screen() -> None:
    assert (await _sent("extraction"))["response_use"] == "extraction"


async def test_no_declaration_sends_none() -> None:
    assert "response_use" not in await _sent(None)


def test_the_generate_request_accepts_only_the_declared_uses() -> None:
    base = {"prompt": "p", "provider": "lm-studio", "model": "m"}
    assert GenerateRequest.model_validate(base).response_use is None
    assert GenerateRequest.model_validate({**base, "response_use": "extraction"}).response_use == (
        "extraction"
    )
    with pytest.raises(ValueError):
        GenerateRequest.model_validate({**base, "response_use": "silent"})
