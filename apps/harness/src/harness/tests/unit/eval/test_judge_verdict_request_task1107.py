"""TASK-1107 F5 — the OpenAI-compatible judge request a groundedness verdict rides on.

* reasoning OFF (the `minimal` floor) also sends the model-native template switch
  ``chat_template_kwargs.enable_thinking: false``, as the note call does — LM Studio
  ignores ``reasoning_effort`` for gemma and reasons ~300 tokens per verdict otherwise;
* a per-call ``response_schema`` becomes a ``json_schema`` response format when the
  endpoint is configured for structured output, and ``max_tokens`` caps that one call;
* ``text`` / ``none`` keep meaning "no constraint" (the operator's choice wins).
"""

from __future__ import annotations

import types

import pytest

from harness.eval.config import JudgeConfig
from harness.eval.judge.providers import OpenAICompatJudgeClient

_SCHEMA = {
    "type": "object",
    "properties": {"supported": {"type": "boolean"}},
    "required": ["supported"],
    "additionalProperties": False,
}


def _client(
    *, fmt: str = "json_schema", update: dict | None = None
) -> tuple[OpenAICompatJudgeClient, dict]:
    cfg = JudgeConfig()
    cfg.openai_compat.json_response_format = fmt
    client = OpenAICompatJudgeClient(cfg.model_copy(update=update) if update else cfg)
    captured: dict = {}

    async def create(**kwargs):  # noqa: ANN003
        captured.update(kwargs)
        message = types.SimpleNamespace(content='{"supported": true}')
        return types.SimpleNamespace(choices=[types.SimpleNamespace(message=message)])

    client._client.chat.completions.create = create  # type: ignore[method-assign]
    return client, captured


@pytest.mark.asyncio
async def test_reasoning_off_sends_enable_thinking_false() -> None:
    client, captured = _client()
    await client.complete([{"role": "user", "content": "hi"}], json_mode=True)
    assert captured["extra_body"]["chat_template_kwargs"] == {"enable_thinking": False}
    assert captured["extra_body"]["reasoning_effort"] == "minimal"


@pytest.mark.asyncio
async def test_a_raised_effort_does_not_switch_thinking_off() -> None:
    client, captured = _client(update={"reasoning_effort": "high"})
    await client.complete([{"role": "user", "content": "hi"}])
    assert "chat_template_kwargs" not in captured["extra_body"]


@pytest.mark.asyncio
async def test_an_explicit_template_switch_in_the_passthrough_is_kept() -> None:
    client, captured = _client(
        update={"extra_body": {"chat_template_kwargs": {"enable_thinking": True, "x": 1}}}
    )
    await client.complete([{"role": "user", "content": "hi"}])
    assert captured["extra_body"]["chat_template_kwargs"] == {"enable_thinking": True, "x": 1}


@pytest.mark.asyncio
async def test_response_schema_becomes_a_json_schema_format_with_a_call_budget() -> None:
    client, captured = _client(fmt="json_schema")
    await client.complete(
        [{"role": "user", "content": "hi"}],
        json_mode=True,
        response_schema=_SCHEMA,
        max_tokens=256,
    )
    assert captured["response_format"] == {
        "type": "json_schema",
        "json_schema": {"name": "verdict", "strict": True, "schema": _SCHEMA},
    }
    assert captured["max_tokens"] == 256


@pytest.mark.asyncio
async def test_json_object_endpoints_take_the_schema_too() -> None:
    client, captured = _client(fmt="json_object")
    await client.complete(
        [{"role": "user", "content": "hi"}], json_mode=True, response_schema=_SCHEMA
    )
    assert captured["response_format"]["type"] == "json_schema"


@pytest.mark.asyncio
async def test_json_schema_endpoint_without_a_schema_sends_no_format() -> None:
    # `{"type": "json_schema"}` with no schema is a request LM Studio refuses.
    client, captured = _client(fmt="json_schema")
    await client.complete([{"role": "user", "content": "hi"}], json_mode=True)
    assert "response_format" not in captured


@pytest.mark.parametrize("fmt", ["text", "none"])
@pytest.mark.asyncio
async def test_text_endpoints_stay_unconstrained(fmt: str) -> None:
    client, captured = _client(fmt=fmt)
    await client.complete(
        [{"role": "user", "content": "hi"}], json_mode=True, response_schema=_SCHEMA
    )
    assert "response_format" not in captured


@pytest.mark.asyncio
async def test_without_a_call_budget_the_configured_one_applies() -> None:
    client, captured = _client()
    await client.complete([{"role": "user", "content": "hi"}])
    assert captured["max_tokens"] == client._config.max_tokens
