"""TASK-1179 OD-3 — a NER agent's nlp call names that agent (attribution only).

`core.agent` runs a NAMED_ENTITY_RECOGNITION agent through `/classify/tokens`. That is the one harness
NLP call made FOR an agent, so it sends the agent's slug as `agent_slug`, and nlp's attempt row (AI
Activity) names it. Clinical NER (`nlp.ner` routing), `core.classify` (a node `modelSlug`) and loop
derive actions run for no agent and send none. The slug comes from the activity's own resolved agent,
so no workflow payload changes and recorded histories replay unchanged.
"""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from harness.services.nlp_client import NlpClient
from harness.temporal.interpreter.models import NodeActivityInput
from harness.temporal.interpreter.nodes import core
from harness.tests.unit.temporal.test_core_agent_ner_task1123 import _agent, _Nlp


@pytest.mark.asyncio
async def test_a_ner_agent_names_itself_on_the_nlp_call(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _noop(*_a: Any, **_k: Any) -> None:
        return None

    nlp = _Nlp(None)
    monkeypatch.setattr(core, "record_and_flush", _noop)
    monkeypatch.setattr(core, "_nlp_client", lambda _s: nlp)
    monkeypatch.setattr(core, "_bound", lambda _p: {"in": "No wounds"})
    monkeypatch.setattr(core, "_texts", lambda value: [value])
    payload = NodeActivityInput.model_construct(tenant_id="t1")
    await core._run_ner(payload, _agent(None), core.now())
    assert nlp.kwargs["agent_slug"] == "medical-ner"


def _client() -> tuple[NlpClient, list[dict[str, Any]]]:
    bodies: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(200, json={"entities": []})

    client = NlpClient(base_url="http://nlp", transport=httpx.MockTransport(handler))
    return client, bodies


@pytest.mark.asyncio
async def test_the_client_sends_the_agent_in_the_body_only_when_given() -> None:
    client, bodies = _client()
    await client.classify_tokens_raw("x", tenant_id="t1", agent_slug="medical-ner")
    await client.classify_tokens_raw("x", tenant_id="t1")
    assert bodies[0]["agent_slug"] == "medical-ner"
    assert "agent_slug" not in bodies[1]
