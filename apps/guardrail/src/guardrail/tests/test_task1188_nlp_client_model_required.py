"""TASK-1188 P2-OD-5 — the guardrail's `apps/nlp` client never sends a call without a model.

`apps/nlp` answers 400 `MODEL_REQUIRED` when no model is named (its startup-default fallback is
gone), so a client with an empty `model_id` must refuse BEFORE the request leaves — fail closed
with the client's own error type, never a call the peer will refuse, and never a fabricated verdict.
"""

from __future__ import annotations

import httpx
import pytest

from guardrail.core.errors import GuardrailUndeterminedError
from guardrail.services.external_nlp_client import NlpGuardClient

TENANT = "11111111-1111-1111-1111-111111111111"
TASKS = {"prompt_safety": {"labels": ["safe", "unsafe"]}}


def _client(model_id: str) -> tuple[NlpGuardClient, list[httpx.Request]]:
    sent: list[httpx.Request] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return httpx.Response(200, json={"results": {"prompt_safety": "safe"}, "entities": []})

    client = NlpGuardClient(
        base_url="http://nlp.invalid",
        service_token="t",
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
        tenant_id=TENANT,
        model_id=model_id,
    )
    return client, sent


@pytest.mark.parametrize("model_id", ["", "   "])
async def test_classify_without_a_model_raises_and_sends_nothing(model_id: str) -> None:
    client, sent = _client(model_id)
    with pytest.raises(GuardrailUndeterminedError):
        await client.classify(TASKS, "text")
    assert sent == []


@pytest.mark.parametrize("model_id", ["", "   "])
async def test_pii_without_a_model_raises_and_sends_nothing(model_id: str) -> None:
    client, sent = _client(model_id)
    with pytest.raises(GuardrailUndeterminedError):
        await client.extract_pii_entities("text")
    assert sent == []


async def test_a_named_model_is_sent_as_model_name() -> None:
    client, sent = _client("a-guard-model")
    await client.classify(TASKS, "text")
    assert len(sent) == 1
    assert b'"model_name":"a-guard-model"' in sent[0].content.replace(b" ", b"")
