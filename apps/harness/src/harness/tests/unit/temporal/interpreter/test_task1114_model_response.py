"""TASK-1114 AC-5 — the admin-only ``model.response`` event, one per LLM candidate call settle.

* Contract: ``model.response`` is an ADMIN type with a required ``nodeId``, a CLOSED data schema
  (the frozen W1 shape plus the optional OD-11/OD-12 media fields), and never reaches the public
  plane.
* Emission: ``core.agent`` appends exactly ONE ``model.response`` per candidate call when that call
  settles — ``ok`` with the TEXT reply's provider / model / timings / tokens / finish reason /
  connection and request ids, ``error`` with a fixed code, ``cancelled`` when the activity is
  cancelled mid-call. The NotePlan finalizer does the same for every plan call it issues.
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from harness.services import composed_prompt_recorder as recorder
from harness.services.text_client import (
    TextGenerationResult,
    TextGuardrailBlocked,
    TextServiceError,
)
from harness.temporal.interpreter import activities as interpreter_activities
from harness.temporal.interpreter.models import NodeActivityInput
from harness.temporal.interpreter.nodes import core
from harness.temporal.interpreter.run_protocol import (
    ADMIN_RUN_EVENT_TYPES,
    PUBLIC_RUN_EVENT_TYPES,
    RUN_EVENT_NODE_SCOPE,
    RUN_EVENT_VISIBILITY,
    run_event_problems,
)
from harness.tests.unit.temporal.interpreter._run_stream_fake import FakeRunStreamRedis
from harness.tests.unit.temporal.interpreter.test_task1035_core_agent_composer import (
    _TENANT,
    _fallback,
    _wire,
)

_RUN = "run-model-response-1"


def _event(data: dict[str, Any]) -> dict[str, Any]:
    return {
        "seq": 10,
        "runId": _RUN,
        "type": "model.response",
        "ts": "2026-10-31T10:00:00.000Z",
        "nodeId": "n_note",
        "data": data,
    }


_OK = {
    "attempt": 1,
    "provider": "lm-studio",
    "model": "gemma",
    "connectionId": "conn-1",
    "fundingTier": "byok",
    "outcome": "ok",
    "finishReason": "stop",
    "ttftMs": 120,
    "latencyMs": 850,
    "tokens": {"in": 5, "out": 2},
    "costEstimate": {"amount": 0.0012, "currency": "USD"},
    "requestId": "req-1",
    "composedPromptId": "01928f3e-7b1a-7c3d-9e2f-0a1b2c3d4e60",
}


class TestTheContract:
    def test_model_response_is_an_admin_type_after_model_request(self) -> None:
        assert "model.response" in ADMIN_RUN_EVENT_TYPES
        assert "model.response" not in PUBLIC_RUN_EVENT_TYPES
        index = ADMIN_RUN_EVENT_TYPES.index("model.request")
        assert ADMIN_RUN_EVENT_TYPES[index + 1] == "model.response"
        assert RUN_EVENT_VISIBILITY["model.response"] == "admin"
        assert RUN_EVENT_NODE_SCOPE["model.response"] == "required"

    def test_the_full_ok_shape_is_valid(self) -> None:
        assert run_event_problems(_event(_OK)) == []

    def test_the_minimal_shape_is_valid(self) -> None:
        data = {"attempt": 2, "provider": "p", "model": "m", "outcome": "error", "latencyMs": 0}
        assert run_event_problems(_event({**data, "errorCode": "MODEL_ERROR"})) == []
        assert run_event_problems(_event({**data, "outcome": "cancelled"})) == []

    def test_the_media_fields_are_valid(self) -> None:
        media = {
            "attempt": 1,
            "provider": "azure-tts",
            "model": "en-US-Jenny",
            "outcome": "ok",
            "latencyMs": 640,
            "ttfaMs": 180,
            "audioSeconds": 3.4,
            "characters": 52,
            "sampleRate": 24000,
            "format": "wav",
            "device": "cpu",
            "inferenceMs": 410,
            "modelVersion": "2026-09",
        }
        assert run_event_problems(_event(media)) == []

    @pytest.mark.parametrize(
        ("change", "problem"),
        [
            ({"content": "SECRET"}, "content"),
            ({"outcome": "timeout"}, "outcome"),
            ({"attempt": 0}, "attempt"),
            ({"fundingTier": "tenant"}, "fundingTier"),
            ({"tokens": {"in": 1}}, "tokens"),
            ({"costEstimate": {"amount": 1}}, "costEstimate"),
            ({"latencyMs": -1}, "latencyMs"),
        ],
    )
    def test_the_schema_is_closed_and_typed(self, change: dict[str, Any], problem: str) -> None:
        problems = run_event_problems(_event({**_OK, **change}))
        assert any(problem in p for p in problems), problems

    @pytest.mark.parametrize("missing", ["attempt", "provider", "model", "outcome", "latencyMs"])
    def test_the_core_fields_are_required(self, missing: str) -> None:
        data = {k: v for k, v in _OK.items() if k != missing}
        assert any(missing in p for p in run_event_problems(_event(data)))

    def test_it_needs_a_node_and_never_reaches_the_public_plane(self) -> None:
        envelope = {k: v for k, v in _event(_OK).items() if k != "nodeId"}
        assert any("nodeId" in p for p in run_event_problems(envelope))
        assert any("admin" in p for p in run_event_problems(_event(_OK), plane="public"))


# ---------------------------------------------------------------------------------------------
# Emission — core.agent (the per-candidate walk)
# ---------------------------------------------------------------------------------------------


def _reply(provider: str, model: str) -> TextGenerationResult:
    return TextGenerationResult(
        content="Hello",
        provider=provider,
        model=model,
        usage={"prompt_tokens": 5, "completion_tokens": 2, "total_tokens": 7},
        latency_ms=900,
        finish_reason="stop",
        stats={"stop_reason": "stop", "total_ms": 850, "ttft_ms": 120},
        usage_detail={"task_id": "t-1", "request_id": "req-1", "connection_id": "conn-1"},
    )


class _Text:
    def __init__(self, behaviour: dict[str, BaseException]) -> None:
        self.behaviour = behaviour
        self.calls: list[dict[str, Any]] = []

    async def generate(self, **kwargs: Any) -> TextGenerationResult:
        self.calls.append(kwargs)
        failure = self.behaviour.get(kwargs["provider"])
        if failure is not None:
            raise failure
        return _reply(kwargs["provider"], kwargs["model"])


@pytest.fixture(name="agent")
def agent_fixture(monkeypatch: pytest.MonkeyPatch):
    stream = FakeRunStreamRedis()
    monkeypatch.setattr(interpreter_activities, "_RUN_EVENT_REDIS", stream, raising=False)
    monkeypatch.setattr(interpreter_activities, "_RUN_EVENT_REDIS_BUILT", True, raising=False)

    async def _noop(*_args: Any, **_kwargs: Any) -> None:
        return None

    monkeypatch.setattr(core, "record_and_flush", _noop)
    monkeypatch.setattr(core, "record_generation_and_flush", _noop)
    #: Every composed-prompt record body posted (``_go.recorded``).
    recorded: list[dict[str, Any]] = []

    async def _capture(body: dict[str, Any], _tenant_id: str) -> None:
        recorded.append(body)

    monkeypatch.setattr(recorder, "_send", _capture)

    async def _go(
        behaviour: dict[str, BaseException] | None = None,
        chain: list[dict[str, Any]] | None = None,
    ) -> tuple[Any, list[dict[str, Any]], list[dict[str, Any]]]:
        text = _Text(behaviour or {})

        class _Api:
            async def verify_governed_prompts(self, **_kwargs: Any) -> dict[str, Any]:
                return {"governed": False, "policyVersion": None}

            async def resolve_agent(self, **_kwargs: Any) -> dict[str, Any]:
                return _wire({"source": "inline", "content": "Summarise."}, chain=chain)

        monkeypatch.setattr(core, "_api_client", lambda _settings: _Api())
        monkeypatch.setattr(core, "_text_client", lambda _settings: text)
        payload = NodeActivityInput(
            node_id="n_note",
            node_type="core.agent",
            config={"agentRef": {"slug": "clinic-summarizer"}},
            tenant_id=_TENANT,
            bound_inputs={"in": "Ada reports chest pain."},
            run_id=_RUN,
            run_context={"trigger": {"q": 1}},
            protocol=2,
        )
        try:
            result = await core.interpreter_core_agent(payload)
        finally:
            await recorder.drain_pending()
        return result, text.calls, stream.events(_RUN)

    _go.recorded = recorded  # type: ignore[attr-defined]
    return _go


def _responses(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [e for e in events if e["type"] == "model.response"]


class TestCoreAgentEmitsOnePerCall:
    @pytest.mark.asyncio
    async def test_one_ok_response_carries_the_text_reply(self, agent) -> None:
        result, calls, events = await agent()
        assert result.status == "SUCCEEDED"
        for event in events:
            assert run_event_problems(event) == [], event
        (response,) = _responses(events)
        assert response["nodeId"] == "n_note"
        data = dict(response["data"])
        assert isinstance(data.pop("composedPromptId"), str)
        assert data == {
            "attempt": 1,
            "provider": calls[0]["provider"],
            "model": calls[0]["model"],
            "outcome": "ok",
            "finishReason": "stop",
            "ttftMs": 120,
            "latencyMs": 850,
            "tokens": {"in": 5, "out": 2},
            "connectionId": "conn-1",
            "requestId": "req-1",
        }
        # It settles AFTER the request it answers.
        types = [e["type"] for e in events]
        assert types.index("model.request") < types.index("model.response")

    @pytest.mark.asyncio
    async def test_a_lost_primary_and_its_serving_fallback_settle_once_each(self, agent) -> None:
        result, calls, events = await agent(
            behaviour={"azure-openai": TextServiceError("down"), "azure": TextServiceError("down")},
            chain=[_fallback("FALLBACK.")],
        )
        assert result.status == "SUCCEEDED", result.reason
        assert len(calls) == 2
        responses = _responses(events)
        assert [r["data"]["attempt"] for r in responses] == [1, 2]
        lost, served = (r["data"] for r in responses)
        assert lost["outcome"] == "error"
        assert lost["errorCode"] == "MODEL_ERROR"
        assert lost["provider"] == calls[0]["provider"]
        assert isinstance(lost["latencyMs"], int) and lost["latencyMs"] >= 0
        assert "tokens" not in lost and "composedPromptId" not in lost
        assert served["outcome"] == "ok"
        assert served["provider"] == "lm-studio"
        assert served["fundingTier"] == "platform"

    @pytest.mark.asyncio
    async def test_a_guardrail_refusal_settles_as_an_error(self, agent) -> None:
        blocked = TextGuardrailBlocked(
            kind="blocked", status_code=422, notice=None, evaluation_ids=[], error_code=None
        )
        result, _calls, events = await agent(behaviour={"azure-openai": blocked, "azure": blocked})
        assert result.status == "DEGRADED"
        (response,) = _responses(events)
        assert response["data"]["outcome"] == "error"
        assert response["data"]["errorCode"] == "GUARDRAIL_BLOCKED"

    @pytest.mark.asyncio
    async def test_a_cancelled_call_settles_as_cancelled_and_still_cancels(self, agent) -> None:
        cancelled = asyncio.CancelledError()
        with pytest.raises(asyncio.CancelledError):
            await agent(behaviour={"azure-openai": cancelled, "azure": cancelled})


class TestCancelledEvent:
    @pytest.mark.asyncio
    async def test_the_cancelled_settle_is_on_the_stream(self, monkeypatch) -> None:
        stream = FakeRunStreamRedis()
        monkeypatch.setattr(interpreter_activities, "_RUN_EVENT_REDIS", stream, raising=False)
        monkeypatch.setattr(interpreter_activities, "_RUN_EVENT_REDIS_BUILT", True, raising=False)
        payload = NodeActivityInput(
            node_id="n_note",
            node_type="core.agent",
            config={},
            tenant_id=_TENANT,
            run_id=_RUN,
            protocol=2,
        )
        trace = core._GenerationTrace(payload)
        await trace.model_failed(
            asyncio.CancelledError(), 0, provider="lm-studio", model="gemma", started=0.0
        )
        (response,) = _responses(stream.events(_RUN))
        assert response["data"]["outcome"] == "cancelled"
        assert "errorCode" not in response["data"]


class TestFundingTier:
    @pytest.mark.parametrize(
        ("tier", "wire"),
        [("tenant", "byok"), ("byok", "byok"), ("platform", "platform"), (None, None), ("x", None)],
    )
    def test_the_harness_tier_maps_onto_the_wire_vocabulary(
        self, tier: str | None, wire: str | None
    ) -> None:
        assert core._wire_funding_tier(tier) == wire


# ---------------------------------------------------------------------------------------------
# Emission — the NotePlan finalizer (every plan call, every candidate)
# ---------------------------------------------------------------------------------------------


async def test_every_plan_call_settles_once_per_candidate(monkeypatch) -> None:
    from harness.tests.unit.note_plan.test_governed_fallback_task1045 import _SAME_MODEL, _run

    result, text, producer, _cap, _persisted = await _run(
        monkeypatch, chain=[_SAME_MODEL], down={"lmstudio"}, protocol=2
    )
    assert result.status == "SUCCEEDED", result.reason
    responses = [e for e in producer.events if e.get("type") == "model.response"]
    # Two plan calls x (primary lost, same-model candidate served) = four calls, four settles.
    assert len(responses) == len(text.calls) == 4
    assert sorted((r["data"]["attempt"], r["data"]["outcome"]) for r in responses) == [
        (1, "error"),
        (1, "error"),
        (2, "ok"),
        (2, "ok"),
    ]
    # Each settle is its own stored event: no two share a dedupe key.
    keys = [r["dedupe_key"] for r in responses]
    assert len(set(keys)) == len(keys)
    for response in responses:
        event = {
            "seq": 1,
            "runId": "run-1",
            "type": "model.response",
            "ts": "2026-10-31T10:00:00.000Z",
            "nodeId": response["node_id"],
            "data": response["data"],
        }
        assert run_event_problems(event) == [], response
