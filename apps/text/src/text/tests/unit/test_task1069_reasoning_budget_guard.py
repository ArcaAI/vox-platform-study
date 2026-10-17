"""TASK-1069 R-1 — reasoning OFF must not leave a note empty on LM Studio.

Measured 2026-10-14 on gemma-4-e2b-it-qat behind LM Studio: with
``reasoning_effort: "none"`` five of twelve production-shaped finalize calls still
reasoned, and one spent 5,235 of its 5,248 completion tokens on reasoning, ending
``finish_reason: length`` with EMPTY content — an empty note.

Two halves, both pinned here (the engine is mocked; no model is loaded):

1. LM Studio also receives the model-native chat-template switch
   (``chat_template_kwargs.enable_thinking: false``) beside ``reasoning_effort``.
2. A guard: when reasoning is OFF and the response comes back empty / near-empty
   because the budget went to reasoning, the call is retried ONCE with a raised
   token cap; a second exhaustion fails with the typed
   ``REASONING_BUDGET_EXHAUSTED`` error, and every outcome is recorded.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

from text.core.defaults import resolve_request_defaults
from text.models.requests import GenerateRequest
from text.tests.conftest import stub_client

OFF = {"enabled": False}
ON_HIGH = {"enabled": True, "effort": "high"}


def _response(
    content: str,
    *,
    finish: str = "stop",
    completion: int = 10,
    reasoning_tokens: int | None = 0,
    reasoning_text: str | None = None,
) -> MagicMock:
    resp = MagicMock()
    choice = MagicMock()
    choice.message.content = content
    choice.message.reasoning_content = reasoning_text
    choice.message.reasoning = None
    choice.finish_reason = finish
    resp.choices = [choice]
    details = {"reasoning_tokens": reasoning_tokens} if reasoning_tokens is not None else None
    resp.usage = {
        "prompt_tokens": 100,
        "completion_tokens": completion,
        "total_tokens": 100 + completion,
        **({"completion_tokens_details": details} if details else {}),
    }
    resp.stats = None
    return resp


EXHAUSTED = _response(
    "", finish="length", completion=5248, reasoning_tokens=5235, reasoning_text="thinking " * 900
)
GOOD = _response("Subjective: cough for three days.", completion=40, reasoning_tokens=0)


def _lmstudio(*responses: MagicMock) -> Any:
    from text.providers.lmstudio import LMStudioProvider

    provider = LMStudioProvider()
    client = stub_client(provider, MagicMock())
    client.chat.completions.create = AsyncMock(side_effect=list(responses))
    return provider


def _create(provider: Any) -> AsyncMock:
    return provider._client_for(None).chat.completions.create


def _req(**overrides: Any) -> GenerateRequest:
    base: dict[str, Any] = {
        "prompt": "Write the note.",
        "provider": "lm-studio",
        "model": "gemma-4-e2b-it-qat",
        "max_tokens": 4096,
    }
    base.update(overrides)
    return GenerateRequest(**base)


@pytest.fixture
def events(monkeypatch) -> list[tuple[str, dict[str, Any]]]:
    import text.core.reasoning as reasoning

    seen: list[tuple[str, dict[str, Any]]] = []

    def _capture(event: str, **fields: Any) -> None:
        seen.append((event, fields))

    monkeypatch.setattr(reasoning.logger, "warning", _capture)
    monkeypatch.setattr(reasoning.logger, "error", _capture)
    monkeypatch.setattr(reasoning.logger, "info", _capture)
    return seen


def _budget_counter(outcome: str) -> float:
    from text.core.metrics import REASONING_BUDGET_EXHAUSTED_TOTAL

    return REASONING_BUDGET_EXHAUSTED_TOTAL.labels(
        provider="lm-studio", model="gemma-4-e2b-it-qat", outcome=outcome
    )._value.get()


# ---------------------------------------------------------------------------
# 1. The model-native switch travels beside `reasoning_effort`
# ---------------------------------------------------------------------------


class TestNativeThinkingSwitch:
    @pytest.mark.asyncio
    async def test_off_sends_the_chat_template_switch_and_the_none_rung(self):
        provider = _lmstudio(GOOD)
        await provider.generate(_req(reasoning=OFF))
        body = _create(provider).call_args.kwargs
        assert body["reasoning_effort"] == "none"
        assert body["extra_body"]["chat_template_kwargs"] == {"enable_thinking": False}
        # The JIT retention hint is not clobbered by the switch.
        assert body["extra_body"]["ttl"] == provider._retention_ttl_s

    @pytest.mark.asyncio
    async def test_on_sends_no_template_switch(self):
        provider = _lmstudio(GOOD)
        await provider.generate(_req(reasoning=ON_HIGH))
        body = _create(provider).call_args.kwargs
        assert body["reasoning_effort"] == "high"
        assert "chat_template_kwargs" not in body.get("extra_body", {})

    @pytest.mark.asyncio
    async def test_absent_sends_no_template_switch(self):
        provider = _lmstudio(GOOD)
        await provider.generate(_req())
        body = _create(provider).call_args.kwargs
        assert "chat_template_kwargs" not in body.get("extra_body", {})

    @pytest.mark.asyncio
    async def test_streaming_off_carries_the_switch_too(self):
        async def _empty():
            for item in ():  # pragma: no cover
                yield item

        provider = _lmstudio()
        _create(provider).side_effect = None
        _create(provider).return_value = _empty()
        async for _ in provider.generate_stream(_req(reasoning=OFF)):
            pass
        body = _create(provider).call_args.kwargs
        assert body["extra_body"]["chat_template_kwargs"] == {"enable_thinking": False}


# ---------------------------------------------------------------------------
# 2. The budget guard
# ---------------------------------------------------------------------------


class TestReasoningBudgetGuard:
    @pytest.mark.asyncio
    async def test_exhausted_budget_is_retried_once_with_a_raised_cap(self, events):
        before = _budget_counter("recovered")
        provider = _lmstudio(EXHAUSTED, GOOD)

        content, _reasoning, stats = await provider.generate(_req(reasoning=OFF))

        assert content == "Subjective: cough for three days."
        calls = _create(provider).call_args_list
        assert len(calls) == 2
        assert calls[0].kwargs["max_tokens"] == 4096
        assert calls[1].kwargs["max_tokens"] == 8192
        # The retry still says "off", with both switches.
        assert calls[1].kwargs["reasoning_effort"] == "none"
        assert calls[1].kwargs["extra_body"]["chat_template_kwargs"] == {"enable_thinking": False}
        assert stats.stop_reason_raw == "stop"
        assert _budget_counter("recovered") == before + 1
        names = [name for name, _ in events]
        assert "text.reasoning.budget_exhausted" in names
        fields = dict(events)["text.reasoning.budget_exhausted"]
        assert fields["reasoning_tokens"] == 5235
        assert fields["provider"] == "lm-studio"

    @pytest.mark.asyncio
    async def test_a_second_exhaustion_fails_with_the_typed_error(self, events):
        from text.core.exceptions import ReasoningBudgetExhaustedError

        before = _budget_counter("failed")
        provider = _lmstudio(EXHAUSTED, EXHAUSTED)

        with pytest.raises(ReasoningBudgetExhaustedError) as caught:
            await provider.generate(_req(reasoning=OFF))

        assert caught.value.error_code == "REASONING_BUDGET_EXHAUSTED"
        assert len(_create(provider).call_args_list) == 2
        assert _budget_counter("failed") == before + 1

    @pytest.mark.asyncio
    async def test_the_raised_cap_defaults_from_the_resolved_budget(self, events):
        provider = _lmstudio(EXHAUSTED, GOOD)
        await provider.generate(_req(reasoning=OFF, max_tokens=None))
        default = resolve_request_defaults(_req(max_tokens=None))["max_tokens"]
        assert _create(provider).call_args_list[1].kwargs["max_tokens"] == default * 2

    @pytest.mark.asyncio
    async def test_near_empty_content_counts_as_exhausted(self, events):
        near_empty = _response(
            "{", finish="length", completion=4096, reasoning_tokens=4090, reasoning_text="t"
        )
        provider = _lmstudio(near_empty, GOOD)
        content, _r, _s = await provider.generate(_req(reasoning=OFF))
        assert content == GOOD.choices[0].message.content
        assert len(_create(provider).call_args_list) == 2

    @pytest.mark.asyncio
    async def test_reasoning_text_is_the_evidence_when_usage_has_no_split(self, events):
        no_split = _response(
            "", finish="length", completion=4096, reasoning_tokens=None, reasoning_text="x" * 9000
        )
        provider = _lmstudio(no_split, GOOD)
        await provider.generate(_req(reasoning=OFF))
        assert len(_create(provider).call_args_list) == 2

    @pytest.mark.asyncio
    async def test_a_caller_pinned_none_rung_is_guarded_too(self, events):
        provider = _lmstudio(EXHAUSTED, GOOD)
        await provider.generate(_req(extra={"reasoning_effort": "none"}))
        assert len(_create(provider).call_args_list) == 2

    @pytest.mark.parametrize(
        ("request_kwargs", "first"),
        [
            # Reasoning was ASKED for: an exhausted budget is the admin's choice, not a leak.
            ({"reasoning": ON_HIGH}, EXHAUSTED),
            # No posture at any tier — the engine decides; nothing to enforce.
            ({}, EXHAUSTED),
            # Ended normally with no content — not a budget problem.
            ({"reasoning": OFF}, _response("", finish="stop", completion=3, reasoning_tokens=0)),
            # A plain truncation of a real note, with no reasoning to blame.
            (
                {"reasoning": OFF},
                _response(
                    "A long note " * 300, finish="length", completion=4096, reasoning_tokens=0
                ),
            ),
        ],
        ids=["reasoning-on", "absent", "stop-empty", "plain-truncation"],
    )
    @pytest.mark.asyncio
    async def test_no_retry_outside_the_leak(self, request_kwargs, first, events):
        provider = _lmstudio(first, GOOD)
        await provider.generate(_req(**request_kwargs))
        assert len(_create(provider).call_args_list) == 1
        assert "text.reasoning.budget_exhausted" not in [name for name, _ in events]


# ---------------------------------------------------------------------------
# 3. The typed error leaves the endpoint as itself — never re-POSTed, never a bare 502
# ---------------------------------------------------------------------------


class TestEndpointContract:
    def test_the_endpoint_does_not_retry_it(self):
        from text.api.endpoints.generate import _classify_provider_failure
        from text.core.exceptions import ReasoningBudgetExhaustedError
        from text.models.requests import RetryConfig
        from text.services.retry_handler import should_retry

        exc = ReasoningBudgetExhaustedError(provider="lm-studio", model="m", reasoning_tokens=1)
        error_type = _classify_provider_failure(exc)
        assert error_type == "reasoning_budget_exhausted"
        assert should_retry(error_type, RetryConfig().retry_on, 0, 3) is False

    def test_it_maps_to_422_with_its_own_code(self):
        # 422, not 502: the outcome is deterministic at temperature 0 (the raised-cap retry
        # already happened), and every peer client (`harness` `is_retryable`, vox-node) re-POSTs
        # a 5xx — a 502 would buy two more full reasoning-bound generations per caller retry.
        from text.core.exception_handlers import _get_status_code
        from text.core.exceptions import ReasoningBudgetExhaustedError

        exc = ReasoningBudgetExhaustedError(provider="lm-studio", model="m", reasoning_tokens=1)
        assert _get_status_code(exc) == 422
        assert exc.error_code == "REASONING_BUDGET_EXHAUSTED"
        # Fixed, non-PHI message: no prompt or reasoning text in it.
        assert "thinking" not in exc.message
