"""TASK-1156 — Anthropic structured output and reasoning OFF, on every Claude model.

Forced `tool_choice` and `thinking: {"type": "disabled"}` are refused by current models, and the
tool path also failed on every model for two shapes HOPE really sends: a template title as the tool
name, and the OpenAI `{name, strict, schema}` envelope as the tool schema.

The route is decided by the SCHEMA, never the model: `output_config.format` when it fits the vendor's
limits, otherwise one non-strict tool with `auto`. The schemas below copy the real producers, because
the seeded live-turn schema is what rules out using `output_config.format` for everything.
"""

from __future__ import annotations

import json
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import anthropic
import httpx
import pytest

from text.models.requests import GenerateRequest
from text.providers import anthropic as anthropic_module
from text.providers.anthropic import AnthropicProvider

UNCONSTRAINED_EVENT = "text.structured_output.unconstrained"
UNENFORCEABLE_EVENT = "text.reasoning.unenforceable"
MODEL = "claude-opus-5-5"
TOOL_NAME_RULE = r"^[a-zA-Z0-9_-]{1,128}$"

OPUS_REFUSAL = (
    '"thinking.type.disabled" is not supported for this model. Use "thinking.type.adaptive" '
    'and "output_config.effort" to control thinking behavior.'
)
SONNET_REFUSAL = (
    '"thinking.type.disabled" is not supported for this model. Use "thinking.type.between_tools" '
    'for the lowest thinking setting, or "thinking.type.adaptive" and "output_config.effort" to '
    "control thinking behavior."
)

# -- the real producers ---------------------------------------------------------------------


def note_plan_format() -> dict[str, Any]:
    """`section_response_format` (`note_plan/executor.py`): envelope, flat required strings."""
    return {
        "type": "json_schema",
        "json_schema": {
            "name": "note_plan_sections_output",
            "strict": True,
            "schema": {
                "type": "object",
                "additionalProperties": False,
                "required": ["assessment", "plan"],
                "properties": {
                    "assessment": {"type": "string", "description": "The assessment."},
                    "plan": {"type": "string", "description": "The plan."},
                },
            },
        },
    }


def document_format(sections: int = 10) -> dict[str, Any]:
    """`document-template-compiler.ts`: bare, every section nullable through a `type` array."""
    keys = [f"section_{index}" for index in range(sections)]
    return {
        "type": "json_schema",
        "strict": True,
        "json_schema": {
            "title": "Consultation Note — New / Referral Visit",
            "type": "object",
            "additionalProperties": False,
            "properties": {key: {"type": ["string", "null"]} for key in keys},
            "required": keys,
        },
    }


def turn_format(sections: int = 11) -> dict[str, Any]:
    """`buildTurnResponseFormat` (`turn-contract.ts`): four unions per section, 44 at eleven."""
    keys = [f"section_{index}" for index in range(sections)]
    nullable = {"type": ["string", "null"]}
    return {
        "type": "json_schema",
        "strict": True,
        "json_schema": {
            "title": "Consultation Note — Follow-up / Review Visit",
            "type": "object",
            "additionalProperties": False,
            "properties": {
                key: {
                    "type": ["object", "null"],
                    "additionalProperties": False,
                    "description": "New clinical text from THIS TURN.",
                    "properties": {
                        "addition": nullable,
                        "revision": nullable,
                        "contradiction": nullable,
                    },
                    "required": ["addition", "revision", "contradiction"],
                }
                for key in keys
            },
            "required": keys,
        },
    }


def soap_format() -> dict[str, Any]:
    """`SOAP_RESPONSE_FORMAT` (`_soap.py`): bare, and its object is not closed."""
    return {
        "type": "json_schema",
        "strict": True,
        "json_schema": {
            "title": "LiveSOAPNote",
            "type": "object",
            "properties": {"subjective": {"type": "string"}, "plan": {"type": "string"}},
            "required": ["subjective", "plan"],
        },
    }


# -- harness --------------------------------------------------------------------------------


def _request(**overrides: Any) -> GenerateRequest:
    return GenerateRequest(prompt="hi", provider="anthropic", model=MODEL, **overrides)


async def _empty_stream() -> Any:
    return
    yield


def _provider(monkeypatch: pytest.MonkeyPatch, create: AsyncMock) -> AnthropicProvider:
    provider = AnthropicProvider()
    client = MagicMock()
    client.messages.create = create
    monkeypatch.setattr(provider, "_client_for", lambda request: client)
    return provider


def _block(block_type: str, **fields: Any) -> MagicMock:
    block = MagicMock()
    block.type = block_type
    for name, value in fields.items():
        setattr(block, name, value)
    return block


def _message(*blocks: MagicMock) -> MagicMock:
    message = MagicMock()
    message.content = list(blocks)
    message.usage = None
    message.stop_reason = "end_turn"
    return message


def _bad_request(text: str) -> anthropic.BadRequestError:
    request = httpx.Request("POST", "https://api.anthropic.com/v1/messages")
    return anthropic.BadRequestError(text, response=httpx.Response(400, request=request), body=None)


async def _drain(provider: AnthropicProvider, request: GenerateRequest) -> list[Any]:
    return [chunk async for chunk in provider.generate_stream(request)]


def _sent_schema(kwargs: dict[str, Any]) -> dict[str, Any]:
    return kwargs["output_config"]["format"]["schema"]


def _objects(node: Any) -> list[dict[str, Any]]:
    """Every object schema in a tree, so a test can say ALL of them closed."""
    found: list[dict[str, Any]] = []
    if isinstance(node, dict):
        if node.get("type") == "object":
            found.append(node)
        for value in node.values():
            found.extend(_objects(value))
    elif isinstance(node, list):
        for value in node:
            found.extend(_objects(value))
    return found


@pytest.fixture
def tracer(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    fake = MagicMock()
    monkeypatch.setattr(anthropic_module, "_get_tracer", lambda: fake)
    return fake


@pytest.fixture
def unconstrained(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, dict[str, Any]]]:
    from text.core import structured_output

    seen: list[tuple[str, dict[str, Any]]] = []
    logger = MagicMock()
    logger.warning.side_effect = lambda event, **fields: seen.append((event, fields))
    monkeypatch.setattr(structured_output, "logger", logger)
    return seen


@pytest.fixture
def unenforceable(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, dict[str, Any]]]:
    from text.core import reasoning

    seen: list[tuple[str, dict[str, Any]]] = []
    logger = MagicMock()
    logger.warning.side_effect = lambda event, **fields: seen.append((event, fields))
    monkeypatch.setattr(reasoning, "logger", logger)
    return seen


# -- AC-1, AC-2: output_config on both paths ------------------------------------------------


class TestWithinTheLimits:
    async def test_generate_uses_output_config_and_no_tool(self, monkeypatch, tracer):
        create = AsyncMock(return_value=_message(_block("text", text='{"plan": "x"}')))
        provider = _provider(monkeypatch, create)

        await provider.generate(_request(response_format=soap_format()))

        kwargs = create.await_args.kwargs
        assert kwargs["output_config"]["format"]["type"] == "json_schema"
        assert "tools" not in kwargs
        assert "tool_choice" not in kwargs

    async def test_stream_uses_the_same_output_config(self, monkeypatch, tracer):
        create = AsyncMock(return_value=_empty_stream())
        provider = _provider(monkeypatch, create)

        await _drain(provider, _request(response_format=soap_format()))

        kwargs = create.await_args.kwargs
        assert kwargs["output_config"]["format"]["type"] == "json_schema"
        assert "tools" not in kwargs

    def test_a_request_without_a_schema_sends_no_output_config(self):
        assert "output_config" not in AnthropicProvider()._build_create_kwargs(_request())

    def test_a_text_format_sends_no_output_config(self):
        kwargs = AnthropicProvider()._build_create_kwargs(
            _request(response_format={"type": "text"})
        )
        assert "output_config" not in kwargs


# -- AC-3: the envelope ---------------------------------------------------------------------


class TestEnvelope:
    def test_only_the_inner_schema_is_sent(self):
        kwargs = AnthropicProvider()._build_create_kwargs(
            _request(response_format=note_plan_format())
        )
        schema = _sent_schema(kwargs)
        assert schema["type"] == "object"
        assert set(schema["properties"]) == {"assessment", "plan"}
        assert "name" not in schema
        assert "strict" not in schema

    def test_a_bare_schema_passes_through(self):
        kwargs = AnthropicProvider()._build_create_kwargs(_request(response_format=soap_format()))
        assert set(_sent_schema(kwargs)["properties"]) == {"subjective", "plan"}

    def test_a_property_called_schema_is_not_an_envelope(self):
        bare = {
            "type": "json_schema",
            "json_schema": {
                "type": "object",
                "properties": {"schema": {"type": "string"}},
                "required": ["schema"],
            },
        }
        kwargs = AnthropicProvider()._build_create_kwargs(_request(response_format=bare))
        assert set(_sent_schema(kwargs)["properties"]) == {"schema"}


# -- AC-4: what the API documents as valid --------------------------------------------------


class TestSentSchemaIsValid:
    @pytest.mark.parametrize("response_format", [document_format(), soap_format()])
    def test_every_object_is_closed(self, response_format):
        kwargs = AnthropicProvider()._build_create_kwargs(_request(response_format=response_format))
        objects = _objects(_sent_schema(kwargs))
        assert objects
        assert all(item["additionalProperties"] is False for item in objects)

    def test_a_nullable_section_stays_nullable(self):
        kwargs = AnthropicProvider()._build_create_kwargs(
            _request(response_format=document_format())
        )
        section = _sent_schema(kwargs)["properties"]["section_0"]
        assert {"type": "null"} in section["anyOf"]
        assert {"type": "string"} in [
            {key: value for key, value in branch.items() if key == "type"}
            for branch in section["anyOf"]
        ]

    def test_a_nullable_object_keeps_its_properties_and_required(self):
        kwargs = AnthropicProvider()._build_create_kwargs(
            _request(response_format=turn_format(sections=3))
        )
        section = _sent_schema(kwargs)["properties"]["section_0"]
        branch = next(item for item in section["anyOf"] if item.get("type") == "object")
        assert set(branch["properties"]) == {"addition", "revision", "contradiction"}
        assert branch["required"] == ["addition", "revision", "contradiction"]
        assert section["description"] == "New clinical text from THIS TURN."

    def test_a_nullable_enum_keeps_its_values(self):
        schema = {
            "type": "json_schema",
            "json_schema": {
                "type": "object",
                "properties": {"side": {"type": ["string", "null"], "enum": ["left", None]}},
                "required": ["side"],
            },
        }
        kwargs = AnthropicProvider()._build_create_kwargs(_request(response_format=schema))
        assert _sent_schema(kwargs)["properties"]["side"]["enum"] == ["left", None]

    def test_the_caller_schema_is_not_mutated(self):
        request = _request(response_format=document_format())
        before = json.dumps(request.response_format.json_schema, sort_keys=True)
        AnthropicProvider()._build_create_kwargs(request)
        assert json.dumps(request.response_format.json_schema, sort_keys=True) == before


# -- AC-5, AC-6: the fallback ---------------------------------------------------------------


def _open_map() -> dict[str, Any]:
    return {
        "type": "json_schema",
        "json_schema": {
            "type": "object",
            "properties": {"extras": {"type": "object", "additionalProperties": True}},
            "required": ["extras"],
        },
    }


def _untyped() -> dict[str, Any]:
    return {
        "type": "json_schema",
        "json_schema": {
            "type": "object",
            "properties": {"anything": {"description": "No declared type."}},
            "required": ["anything"],
        },
    }


def _optional(count: int) -> dict[str, Any]:
    return {
        "type": "json_schema",
        "json_schema": {
            "type": "object",
            "properties": {f"field_{index}": {"type": "string"} for index in range(count)},
            "required": [],
        },
    }


class TestRoute:
    @pytest.mark.parametrize(
        "response_format",
        [document_format(sections=16), _optional(24)],
        ids=["16-unions", "24-optionals"],
    )
    def test_exactly_at_a_limit_stays_on_output_config(self, response_format):
        kwargs = AnthropicProvider()._build_create_kwargs(_request(response_format=response_format))
        assert "output_config" in kwargs

    @pytest.mark.parametrize(
        "response_format",
        [document_format(sections=17), _optional(25), turn_format(), _open_map(), _untyped()],
        ids=["17-unions", "25-optionals", "live-turn", "open-map", "untyped"],
    )
    def test_anything_else_does_not(self, response_format):
        kwargs = AnthropicProvider()._build_create_kwargs(_request(response_format=response_format))
        assert "output_config" not in kwargs


class TestFallback:
    async def test_generate_sends_one_unforced_tool(self, monkeypatch, tracer, unconstrained):
        create = AsyncMock(return_value=_message(_block("text", text="{}")))
        provider = _provider(monkeypatch, create)

        await provider.generate(_request(response_format=turn_format()))

        kwargs = create.await_args.kwargs
        assert "output_config" not in kwargs
        assert len(kwargs["tools"]) == 1
        assert kwargs["tool_choice"]["type"] == "auto"
        assert "strict" not in kwargs["tools"][0]
        assert [event for event, _ in unconstrained] == [UNCONSTRAINED_EVENT]

    async def test_the_tool_name_is_legal_whatever_the_title(
        self, monkeypatch, tracer, unconstrained
    ):
        import re

        create = AsyncMock(return_value=_message(_block("text", text="{}")))
        provider = _provider(monkeypatch, create)

        await provider.generate(_request(response_format=turn_format()))

        assert re.fullmatch(TOOL_NAME_RULE, create.await_args.kwargs["tools"][0]["name"])

    async def test_the_tool_carries_the_bare_schema_of_an_envelope(
        self, monkeypatch, tracer, unconstrained
    ):
        wrapped = {
            "type": "json_schema",
            "json_schema": {"name": "x", "strict": True, "schema": _open_map()["json_schema"]},
        }
        create = AsyncMock(return_value=_message(_block("text", text="{}")))
        provider = _provider(monkeypatch, create)

        await provider.generate(_request(response_format=wrapped))

        assert create.await_args.kwargs["tools"][0]["input_schema"]["type"] == "object"

    async def test_the_system_prompt_is_kept_and_extended(self, monkeypatch, tracer, unconstrained):
        create = AsyncMock(return_value=_message(_block("text", text="{}")))
        provider = _provider(monkeypatch, create)

        await provider.generate(
            _request(response_format=turn_format(), system_prompt="You are a scribe.")
        )

        system = create.await_args.kwargs["system"]
        assert system.startswith("You are a scribe.")
        assert create.await_args.kwargs["tools"][0]["name"] in system

    async def test_a_stream_sends_no_tool_and_warns(self, monkeypatch, tracer, unconstrained):
        create = AsyncMock(return_value=_empty_stream())
        provider = _provider(monkeypatch, create)

        await _drain(provider, _request(response_format=turn_format()))

        kwargs = create.await_args.kwargs
        assert "tools" not in kwargs
        assert "output_config" not in kwargs
        assert [event for event, _ in unconstrained] == [UNCONSTRAINED_EVENT]

    async def test_a_schema_that_fits_warns_nothing(self, monkeypatch, tracer, unconstrained):
        create = AsyncMock(return_value=_message(_block("text", text="{}")))
        provider = _provider(monkeypatch, create)

        await provider.generate(_request(response_format=note_plan_format()))

        assert unconstrained == []


# -- AC-7: reading the answer ---------------------------------------------------------------


class TestExtract:
    async def test_text_json_is_the_content(self, monkeypatch, tracer):
        create = AsyncMock(return_value=_message(_block("text", text='{"plan": "x"}')))
        provider = _provider(monkeypatch, create)

        content, _, _ = await provider.generate(_request(response_format=soap_format()))

        assert json.loads(content) == {"plan": "x"}

    async def test_thinking_before_the_json_stays_reasoning(self, monkeypatch, tracer):
        create = AsyncMock(
            return_value=_message(
                _block("thinking", thinking="weighing it"),
                _block("text", text='{"plan": "x"}'),
            )
        )
        provider = _provider(monkeypatch, create)

        content, reasoning, _ = await provider.generate(_request(response_format=soap_format()))

        assert json.loads(content) == {"plan": "x"}
        assert reasoning == "weighing it"

    async def test_a_tool_answer_is_the_content(self, monkeypatch, tracer, unconstrained):
        create = AsyncMock(
            return_value=_message(
                _block("thinking", thinking="weighing it"),
                _block("text", text="Here is the note."),
                _block("tool_use", input={"section_0": None}),
            )
        )
        provider = _provider(monkeypatch, create)

        content, reasoning, _ = await provider.generate(_request(response_format=turn_format()))

        assert json.loads(content) == {"section_0": None}
        assert reasoning == "weighing it"

    async def test_no_tool_call_falls_back_to_the_text(self, monkeypatch, tracer, unconstrained):
        create = AsyncMock(return_value=_message(_block("text", text="Prose answer.")))
        provider = _provider(monkeypatch, create)

        content, _, _ = await provider.generate(_request(response_format=turn_format()))

        assert content == "Prose answer."


# -- AC-8 to AC-11: reasoning OFF -----------------------------------------------------------

OFF = {"enabled": False}


class TestReasoningOff:
    async def test_the_first_call_says_disabled(self, monkeypatch, tracer):
        create = AsyncMock(return_value=_message(_block("text", text="ok")))
        provider = _provider(monkeypatch, create)

        await provider.generate(_request(reasoning=OFF))

        assert create.await_count == 1
        assert create.await_args.kwargs["thinking"] == {"type": "disabled"}

    async def test_generate_retries_with_no_thinking(self, monkeypatch, tracer, unenforceable):
        create = AsyncMock(
            side_effect=[_bad_request(OPUS_REFUSAL), _message(_block("text", text="ok"))]
        )
        provider = _provider(monkeypatch, create)

        content, _, _ = await provider.generate(_request(reasoning=OFF))

        assert content == "ok"
        assert create.await_count == 2
        assert "thinking" not in create.await_args.kwargs

    async def test_stream_retries_with_no_thinking(self, monkeypatch, tracer, unenforceable):
        create = AsyncMock(side_effect=[_bad_request(OPUS_REFUSAL), _empty_stream()])
        provider = _provider(monkeypatch, create)

        await _drain(provider, _request(reasoning=OFF))

        assert create.await_count == 2
        assert "thinking" not in create.await_args.kwargs
        assert create.await_args.kwargs["stream"] is True

    async def test_between_tools_is_used_when_the_error_names_it(
        self, monkeypatch, tracer, unenforceable
    ):
        create = AsyncMock(
            side_effect=[_bad_request(SONNET_REFUSAL), _message(_block("text", text="ok"))]
        )
        provider = _provider(monkeypatch, create)

        await provider.generate(_request(reasoning=OFF))

        assert create.await_args.kwargs["thinking"] == {"type": "between_tools"}
        assert unenforceable == []

    async def test_thinking_left_on_is_recorded(self, monkeypatch, tracer, unenforceable):
        create = AsyncMock(
            side_effect=[_bad_request(OPUS_REFUSAL), _message(_block("text", text="ok"))]
        )
        provider = _provider(monkeypatch, create)

        await provider.generate(_request(reasoning=OFF))

        assert [event for event, _ in unenforceable] == [UNENFORCEABLE_EVENT]
        assert unenforceable[0][1]["reason"] == "off_not_expressible"

    async def test_the_retry_keeps_the_rest_of_the_request(
        self, monkeypatch, tracer, unenforceable
    ):
        create = AsyncMock(
            side_effect=[_bad_request(OPUS_REFUSAL), _message(_block("text", text="{}"))]
        )
        provider = _provider(monkeypatch, create)

        await provider.generate(_request(reasoning=OFF, response_format=soap_format()))

        first, second = create.await_args_list
        assert first.kwargs["thinking"] == {"type": "disabled"}
        assert second.kwargs["output_config"] == first.kwargs["output_config"]

    async def test_a_second_refusal_is_not_retried(self, monkeypatch, tracer, unenforceable):
        create = AsyncMock(
            side_effect=[_bad_request(OPUS_REFUSAL), _bad_request("Schema is too complex")]
        )
        provider = _provider(monkeypatch, create)

        with pytest.raises(anthropic.BadRequestError):
            await provider.generate(_request(reasoning=OFF))

        assert create.await_count == 2

    async def test_any_other_400_propagates(self, monkeypatch, tracer):
        create = AsyncMock(side_effect=_bad_request("Schema is too complex for compilation"))
        provider = _provider(monkeypatch, create)

        with pytest.raises(anthropic.BadRequestError):
            await provider.generate(_request(reasoning=OFF))

        assert create.await_count == 1

    async def test_the_same_text_without_disabled_thinking_is_not_retried(
        self, monkeypatch, tracer
    ):
        create = AsyncMock(side_effect=_bad_request(OPUS_REFUSAL))
        provider = _provider(monkeypatch, create)

        with pytest.raises(anthropic.BadRequestError):
            await provider.generate(_request())

        assert create.await_count == 1


# -- through the real SDK: the message and body are the SDK's own, not this file's ----------


class TestThroughTheRealClient:
    @staticmethod
    def _provider(monkeypatch: pytest.MonkeyPatch, handler: Any) -> AnthropicProvider:
        client = anthropic.AsyncAnthropic(
            api_key="test",
            max_retries=0,
            http_client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
        )
        provider = AnthropicProvider()
        monkeypatch.setattr(provider, "_client_for", lambda request: client)
        return provider

    @staticmethod
    def _answer(text: str) -> dict[str, Any]:
        return {
            "id": "msg_1",
            "type": "message",
            "role": "assistant",
            "model": MODEL,
            "content": [{"type": "text", "text": text}],
            "stop_reason": "end_turn",
            "stop_sequence": None,
            "usage": {"input_tokens": 1, "output_tokens": 1},
        }

    @pytest.mark.parametrize(
        ("refusal", "expected"),
        [(OPUS_REFUSAL, None), (SONNET_REFUSAL, {"type": "between_tools"})],
        ids=["opus", "sonnet"],
    )
    async def test_the_documented_400_body_triggers_the_retry(
        self, monkeypatch, tracer, unenforceable, refusal, expected
    ):
        bodies: list[dict[str, Any]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            bodies.append(json.loads(request.content))
            if len(bodies) == 1:
                error = {"type": "invalid_request_error", "message": refusal}
                return httpx.Response(400, json={"type": "error", "error": error})
            return httpx.Response(200, json=self._answer("ok"))

        provider = self._provider(monkeypatch, handler)

        content, _, _ = await provider.generate(_request(reasoning=OFF))

        assert content == "ok"
        assert bodies[0]["thinking"] == {"type": "disabled"}
        assert bodies[1].get("thinking") == expected

    async def test_the_schema_reaches_the_request_body(self, monkeypatch, tracer):
        bodies: list[dict[str, Any]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            bodies.append(json.loads(request.content))
            return httpx.Response(200, json=self._answer('{"assessment": "a", "plan": "p"}'))

        provider = self._provider(monkeypatch, handler)

        content, _, _ = await provider.generate(_request(response_format=note_plan_format()))

        assert json.loads(content) == {"assessment": "a", "plan": "p"}
        sent = bodies[0]["output_config"]["format"]
        assert sent["type"] == "json_schema"
        assert sent["schema"]["additionalProperties"] is False
        assert "tools" not in bodies[0]
