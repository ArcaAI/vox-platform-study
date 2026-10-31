"""TASK-1114 AC-6 — ``composedPromptId`` is real: the harness pre-allocates a UUIDv7 per LLM call.

The id is sent as ``id`` in the ``POST /api/v1/internal/composed-prompts`` body (the gateway stores
the record under it, idempotently) and carried on ``prompt.composed.composedPromptId`` and
``model.response.composedPromptId``, so the console reads the messages through
``GET admin/composed-prompts/:id``. A ``model.response`` names an id only when its call settled
``ok`` (only then is a record posted). Recording stays best-effort: it never fails the run.
"""

from __future__ import annotations

import uuid
from typing import Any

import httpx
import pytest

from harness.services import composed_prompt_recorder as recorder
from harness.services.api_client import ApiClient
from harness.services.text_client import TextServiceError
from harness.tests.unit.temporal.interpreter.test_task1035_core_agent_composer import _fallback
from harness.tests.unit.temporal.interpreter.test_task1114_model_response import (  # noqa: F401
    agent_fixture,
)


def _is_uuid7(value: Any) -> bool:
    try:
        parsed = uuid.UUID(str(value))
    except ValueError:
        return False
    return parsed.version == 7 and str(parsed) == value


class TestTheBody:
    def test_the_id_rides_on_the_body_when_given(self) -> None:
        body = recorder.composed_prompt_body(
            phase="workflow",
            provider="lm-studio",
            egress=None,
            system="s",
            user="u",
            record_id="01928f3e-7b1a-7c3d-9e2f-0a1b2c3d4e60",
        )
        assert body["id"] == "01928f3e-7b1a-7c3d-9e2f-0a1b2c3d4e60"

    def test_no_id_is_omitted_never_null(self) -> None:
        body = recorder.composed_prompt_body(
            phase="workflow", provider="lm-studio", egress=None, system="s", user="u"
        )
        assert "id" not in body

    def test_a_new_id_is_a_uuid7_and_unique(self) -> None:
        ids = {recorder.new_composed_prompt_id() for _ in range(64)}
        assert len(ids) == 64
        assert all(_is_uuid7(i) for i in ids)

    @pytest.mark.asyncio
    async def test_record_posts_the_id(self, monkeypatch: pytest.MonkeyPatch) -> None:
        sent: list[dict[str, Any]] = []

        async def _capture(body: dict[str, Any], _tenant_id: str) -> None:
            sent.append(body)

        monkeypatch.setattr(recorder, "_send", _capture)
        recorder.record_composed_prompt(
            tenant_id="t-1",
            phase="workflow",
            provider="lm-studio",
            egress=None,
            system="s",
            user="u",
            record_id="01928f3e-7b1a-7c3d-9e2f-0a1b2c3d4e60",
        )
        await recorder.drain_pending()
        assert [b["id"] for b in sent] == ["01928f3e-7b1a-7c3d-9e2f-0a1b2c3d4e60"]

    @pytest.mark.asyncio
    async def test_a_refused_record_never_surfaces(self, monkeypatch: pytest.MonkeyPatch) -> None:
        async def _refused(_body: dict[str, Any], _tenant_id: str) -> None:
            raise RuntimeError("409")

        monkeypatch.setattr(recorder, "_send", _refused)
        recorder.record_composed_prompt(
            tenant_id="t-1",
            phase="workflow",
            provider="p",
            egress=None,
            system="s",
            user="u",
            record_id=recorder.new_composed_prompt_id(),
        )
        await recorder.drain_pending()


class TestTheApiClient:
    @pytest.mark.asyncio
    async def test_the_post_carries_the_id_in_its_json_body(self) -> None:
        import json

        seen: list[dict[str, Any]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            seen.append(json.loads(request.content))
            return httpx.Response(202)

        client = ApiClient(
            "http://api", service_token="tok", transport=httpx.MockTransport(handler)
        )
        await client.record_composed_prompt(
            {"id": "01928f3e-7b1a-7c3d-9e2f-0a1b2c3d4e60", "phase": "workflow"}, tenant_id="t-1"
        )
        assert seen == [{"id": "01928f3e-7b1a-7c3d-9e2f-0a1b2c3d4e60", "phase": "workflow"}]


class TestCoreAgentCarriesTheId:
    @pytest.mark.asyncio
    async def test_composed_response_and_record_share_one_id(self, agent) -> None:
        result, _calls, events = await agent()
        assert result.status == "SUCCEEDED"
        (composed,) = [e for e in events if e["type"] == "prompt.composed"]
        (response,) = [e for e in events if e["type"] == "model.response"]
        (body,) = agent.recorded
        record_id = body["id"]
        assert _is_uuid7(record_id)
        assert composed["data"]["composedPromptId"] == record_id
        assert response["data"]["composedPromptId"] == record_id

    @pytest.mark.asyncio
    async def test_each_candidate_has_its_own_id(self, agent) -> None:
        result, _calls, events = await agent(
            behaviour={"azure-openai": TextServiceError("down"), "azure": TextServiceError("down")},
            chain=[_fallback("FALLBACK.")],
        )
        assert result.status == "SUCCEEDED", result.reason
        composed = [e["data"]["composedPromptId"] for e in events if e["type"] == "prompt.composed"]
        assert len(composed) == 2 and len(set(composed)) == 2
        assert all(_is_uuid7(i) for i in composed)
        lost, served = (e["data"] for e in events if e["type"] == "model.response")
        assert "composedPromptId" not in lost
        # Only the call that served is recorded, under the id its composition announced.
        (body,) = agent.recorded
        assert served["composedPromptId"] == body["id"] == composed[1]


async def test_the_note_plan_announces_the_first_calls_id(monkeypatch) -> None:
    from harness.tests.unit.note_plan.test_governed_fallback_task1045 import _SAME_MODEL, _run

    sent: list[dict[str, Any]] = []

    async def _capture(body: dict[str, Any], _tenant_id: str) -> None:
        sent.append(body)

    monkeypatch.setattr(recorder, "_send", _capture)
    result, _text, producer, _cap, _persisted = await _run(
        monkeypatch, chain=[_SAME_MODEL], down=set(), protocol=2
    )
    await recorder.drain_pending()
    assert result.status == "SUCCEEDED", result.reason
    recorded_ids = [b["id"] for b in sent]
    assert len(recorded_ids) == 2 and len(set(recorded_ids)) == 2
    assert all(_is_uuid7(i) for i in recorded_ids)
    (composed,) = [e for e in producer.events if e.get("type") == "prompt.composed"]
    assert composed["data"]["composedPromptId"] in recorded_ids
    responses = [e for e in producer.events if e.get("type") == "model.response"]
    assert sorted(r["data"]["composedPromptId"] for r in responses) == sorted(recorded_ids)
