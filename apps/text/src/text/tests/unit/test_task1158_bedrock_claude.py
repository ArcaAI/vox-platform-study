"""TASK-1158 — Claude on Bedrock. TASK-1159 changed the other families' tool, not their sampling.

Bedrock's Converse API carried the shapes TASK-1155 and TASK-1156 removed from the direct adapter:
sampling parameters, a forced tool, a template title as the tool name, and the OpenAI envelope as the
tool schema. It also read only `text` blocks, so a tool answer came back empty on every family.

Claude is recognised by the vendor namespace of the id, never by a list of model names. An id that
shows no namespace, such as an application inference profile ARN, keeps its sampling parameters.
"""

from __future__ import annotations

import json
import re
from typing import Any
from unittest.mock import MagicMock

import botocore.session
import pytest
from botocore.validate import ParamValidator

from text.core.runtime_defaults import PROVIDER_TIMEOUT_FLOOR_S
from text.core.structured_output import STRUCTURED_TOOL_INSTRUCTION
from text.models.requests import GenerateRequest, ResponseFormat
from text.providers import bedrock as bedrock_module
from text.providers.bedrock import BedrockProvider
from text.tests.conftest import connected, stub_client

CLAUDE = "us.anthropic.claude-opus-5-5"
OTHER = "meta.llama3-70b-instruct-v1:0"
TOOL_NAME = "structured_output"
SAMPLING_DROPPED_EVENT = "text.generation.sampling_dropped"
UNCONSTRAINED_EVENT = "text.structured_output.unconstrained"
SEEDED_TITLE = "Consultation Note — New / Referral Visit"

_SERVICE = botocore.session.get_session().get_service_model("bedrock-runtime")


def note_plan_schema() -> dict[str, Any]:
    """`section_response_format`: the OpenAI envelope, flat required strings."""
    return {
        "name": "note_plan_sections_output",
        "strict": True,
        "schema": {
            "type": "object",
            "additionalProperties": False,
            "required": ["assessment"],
            "properties": {"assessment": {"type": "string"}},
        },
    }


def nullable_schema(count: int) -> dict[str, Any]:
    """`document-template-compiler.ts`: bare, titled, each section nullable through a `type` array."""
    keys = [f"section_{index}" for index in range(count)]
    return {
        "title": SEEDED_TITLE,
        "type": "object",
        "additionalProperties": False,
        "required": keys,
        "properties": {key: {"type": ["string", "null"]} for key in keys},
    }


def optional_schema(count: int) -> dict[str, Any]:
    return {
        "type": "object",
        "additionalProperties": False,
        "properties": {f"field_{index}": {"type": "string"} for index in range(count)},
    }


def _request(
    model: str = CLAUDE, schema: dict[str, Any] | None = None, **overrides: Any
) -> GenerateRequest:
    if schema is not None:
        overrides["response_format"] = ResponseFormat(type="json_schema", json_schema=schema)
    return connected(
        GenerateRequest(prompt="hi", provider="bedrock", model=model, **overrides),
        region="us-east-1",
    )


def _build(request: GenerateRequest, *, streaming: bool = False) -> dict[str, Any]:
    return BedrockProvider()._build_converse_params(request, streaming=streaming)


def _sent_schema(params: dict[str, Any]) -> dict[str, Any]:
    text_format = params["outputConfig"]["textFormat"]
    assert text_format["type"] == "json_schema"
    return json.loads(text_format["structure"]["jsonSchema"]["schema"])


def _response(*blocks: dict[str, Any]) -> dict[str, Any]:
    return {
        "output": {"message": {"content": list(blocks)}},
        "stopReason": "end_turn",
        "usage": {"inputTokens": 1, "outputTokens": 1},
    }


def _provider(client: MagicMock) -> BedrockProvider:
    provider = BedrockProvider()
    stub_client(provider, client)
    return provider


async def _drain(provider: BedrockProvider, request: GenerateRequest) -> list[Any]:
    return [chunk async for chunk in provider.generate_stream(request)]


def _stream_client() -> MagicMock:
    client = MagicMock()
    client.converse_stream.return_value = {
        "stream": iter(
            [
                {"contentBlockDelta": {"delta": {"text": "ok"}}},
                {"messageStop": {"stopReason": "end_turn"}},
                {"metadata": {"usage": {"inputTokens": 1, "outputTokens": 1}}},
            ]
        )
    }
    return client


@pytest.fixture
def sampling_warnings(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, dict[str, Any]]]:
    from text.core import defaults

    seen: list[tuple[str, dict[str, Any]]] = []
    logger = MagicMock()
    logger.warning.side_effect = lambda event, **fields: seen.append((event, fields))
    monkeypatch.setattr(defaults, "logger", logger)
    monkeypatch.setattr(defaults, "_WARNED_DROPS", set())
    return seen


@pytest.fixture
def unconstrained(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, dict[str, Any]]]:
    from text.core import structured_output

    seen: list[tuple[str, dict[str, Any]]] = []
    logger = MagicMock()
    logger.warning.side_effect = lambda event, **fields: seen.append((event, fields))
    monkeypatch.setattr(structured_output, "logger", logger)
    return seen


@pytest.fixture
def tracer(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    fake = MagicMock()
    monkeypatch.setattr(bedrock_module, "_get_tracer", lambda: fake)
    return fake


class TestRecognisingClaude:
    """AC-1. The namespace is AWS's own id grammar, so a future Claude needs no change here."""

    @pytest.mark.parametrize(
        "model_id",
        [
            "anthropic.claude-opus-5-5",
            "anthropic.claude-3-haiku-20240307-v1:0",
            "us.anthropic.claude-opus-5-5",
            "eu.anthropic.claude-opus-5-5",
            "apac.anthropic.claude-sonnet-4-20250514-v1:0",
            "global.anthropic.claude-opus-5-5",
            "us-gov.anthropic.claude-opus-5-5",
            "arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-opus-4-6-v1",
            "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-opus-5-5",
        ],
    )
    def test_an_id_in_the_anthropic_namespace_is_claude(self, model_id):
        assert bedrock_module._is_claude(model_id) is True

    @pytest.mark.parametrize(
        "model_id",
        [
            "meta.llama3-70b-instruct-v1:0",
            "us.meta.llama3-3-70b-instruct-v1:0",
            "amazon.nova-pro-v1:0",
            "mistral.mistral-large-2407-v1:0",
            "openai.gpt-oss-120b-1:0",
            "test-model",
            "my-anthropic.model",
            "arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc123",
            "arn:aws:bedrock:us-east-1:123456789012:provisioned-model/abc123",
            None,
            "",
        ],
    )
    def test_any_other_id_is_not(self, model_id):
        assert bedrock_module._is_claude(model_id) is False

    def test_the_id_a_connection_pins_is_the_one_read(self):
        request = connected(
            GenerateRequest(prompt="hi", provider="bedrock", model=OTHER, temperature=0.2),
            region="us-east-1",
            model=CLAUDE,
        )

        assert "temperature" not in _build(request)["inferenceConfig"]


class TestClaudeSendsNoSampling:
    """AC-2."""

    @pytest.mark.parametrize("streaming", [False, True])
    def test_only_max_tokens_reaches_the_wire(self, streaming):
        params = _build(_request(temperature=0.2, top_p=0.8, max_tokens=500), streaming=streaming)

        assert params["inferenceConfig"] == {"maxTokens": 500}

    def test_the_floors_do_not_reach_the_wire_either(self):
        assert set(_build(_request())["inferenceConfig"]) == {"maxTokens"}

    def test_a_named_value_is_recorded_as_dropped(self, sampling_warnings):
        _build(_request(temperature=0.2, top_p=0.8))

        drops = [fields for event, fields in sampling_warnings if event == SAMPLING_DROPPED_EVENT]
        assert [fields["parameter"] for fields in drops] == ["temperature", "top_p"]
        assert {fields["provider"] for fields in drops} == {"bedrock"}
        assert {fields["model"] for fields in drops} == {CLAUDE}

    def test_a_value_nobody_named_is_not_a_drop(self, sampling_warnings):
        _build(_request())

        assert [e for e, _fields in sampling_warnings if e == SAMPLING_DROPPED_EVENT] == []

    async def test_generate_span_reports_no_temperature(self, tracer):
        client = MagicMock()
        client.converse.return_value = _response({"text": "ok"})

        await _provider(client).generate(_request(temperature=0.2))

        attributes = tracer.start_as_current_span.call_args.kwargs["attributes"]
        assert "gen_ai.request.temperature" not in attributes

    async def test_generate_stream_span_reports_no_temperature(self, tracer):
        await _drain(_provider(_stream_client()), _request(temperature=0.2))

        attributes = tracer.start_as_current_span.call_args.kwargs["attributes"]
        assert "gen_ai.request.temperature" not in attributes


class TestOtherFamiliesKeepTheirSampling:
    """AC-3, as TASK-1159 left it: sampling stays, and the tool is that ticket's default route."""

    def test_the_whole_generate_call(self):
        schema = {"title": "ClinicalNote", "type": "object", "properties": {}}

        params = _build(_request(OTHER, schema, temperature=0.2, top_p=0.8, max_tokens=500))

        assert params == {
            "modelId": OTHER,
            "messages": [{"role": "user", "content": [{"text": "hi"}]}],
            "inferenceConfig": {"temperature": 0.2, "maxTokens": 500, "topP": 0.8},
            "system": [{"text": STRUCTURED_TOOL_INSTRUCTION}],
            "toolConfig": {
                "tools": [
                    {
                        "toolSpec": {
                            "name": TOOL_NAME,
                            "description": "Structured output schema",
                            "inputSchema": {"json": schema},
                        }
                    }
                ],
                "toolChoice": {"auto": {}},
            },
        }

    def test_the_whole_stream_call(self):
        schema = {"title": "ClinicalNote", "type": "object", "properties": {}}

        params = _build(
            _request(OTHER, schema, temperature=0.2, top_p=0.8, max_tokens=500), streaming=True
        )

        assert params == {
            "modelId": OTHER,
            "messages": [{"role": "user", "content": [{"text": "hi"}]}],
            "inferenceConfig": {"temperature": 0.2, "maxTokens": 500, "topP": 0.8},
        }

    def test_an_opaque_arn_keeps_its_sampling(self):
        arn = "arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc123"

        params = _build(_request(arn, temperature=0.2))

        assert params["inferenceConfig"]["temperature"] == 0.2

    async def test_the_span_still_reports_the_temperature(self, tracer):
        client = MagicMock()
        client.converse.return_value = _response({"text": "ok"})

        await _provider(client).generate(_request(OTHER, temperature=0.2))

        attributes = tracer.start_as_current_span.call_args.kwargs["attributes"]
        assert attributes["gen_ai.request.temperature"] == 0.2

    def test_no_warning_for_a_family_that_still_takes_the_value(self, sampling_warnings):
        _build(_request(OTHER, temperature=0.2))

        assert [e for e, _fields in sampling_warnings if e == SAMPLING_DROPPED_EVENT] == []


class TestClaudeSchemaWithinTheLimits:
    """AC-4."""

    @pytest.mark.parametrize("streaming", [False, True])
    def test_output_config_carries_the_schema_and_no_tool_is_offered(self, streaming):
        params = _build(_request(schema=nullable_schema(10)), streaming=streaming)

        assert "toolConfig" not in params
        sent = _sent_schema(params)
        assert sent["additionalProperties"] is False
        assert sent["properties"]["section_0"] == {"anyOf": [{"type": "string"}, {"type": "null"}]}

    def test_the_envelope_is_unwrapped(self):
        params = _build(_request(schema=note_plan_schema()))

        sent = _sent_schema(params)
        assert sent["type"] == "object"
        assert "strict" not in sent
        assert list(sent["properties"]) == ["assessment"]

    def test_the_schema_travels_as_a_string_under_a_valid_name(self):
        params = _build(_request(schema=note_plan_schema()))

        definition = params["outputConfig"]["textFormat"]["structure"]["jsonSchema"]
        assert isinstance(definition["schema"], str)
        assert definition["name"] == TOOL_NAME

    @pytest.mark.parametrize(
        ("operation", "streaming"), [("Converse", False), ("ConverseStream", True)]
    )
    def test_the_pinned_service_model_accepts_the_call(self, operation, streaming):
        params = _build(_request(schema=note_plan_schema()), streaming=streaming)

        shape = _SERVICE.operation_model(operation).input_shape
        report = ParamValidator().validate(params, shape)
        assert not report.has_errors(), report.generate_report()


class TestClaudeSchemaOverTheLimits:
    """AC-5. The seeded live-turn schema has 40 to 44 unions, so this is a real route."""

    @pytest.mark.parametrize(
        "schema",
        [
            pytest.param(nullable_schema(44), id="44-unions"),
            pytest.param(optional_schema(13), id="13-optionals"),
            pytest.param(
                {
                    "type": "object",
                    "properties": {"note": {"type": "object", "additionalProperties": True}},
                },
                id="free-form-object",
            ),
            pytest.param(
                {"type": "object", "properties": {"note": {"description": "untyped"}}},
                id="untyped-property",
            ),
        ],
    )
    def test_one_auto_tool_is_offered_and_recorded(self, schema, unconstrained):
        params = _build(_request(schema=schema))

        assert "outputConfig" not in params
        tool_config = params["toolConfig"]
        assert tool_config["toolChoice"] == {"auto": {}}
        (tool,) = tool_config["tools"]
        assert tool["toolSpec"]["name"] == TOOL_NAME
        assert tool["toolSpec"]["inputSchema"]["json"] == schema
        assert "strict" not in tool["toolSpec"]
        assert [event for event, _fields in unconstrained] == [UNCONSTRAINED_EVENT]
        assert unconstrained[0][1] == {"provider": "bedrock", "model": CLAUDE}

    def test_the_tool_name_is_one_the_service_accepts_whatever_the_title(self):
        params = _build(_request(schema=nullable_schema(44)))

        name = params["toolConfig"]["tools"][0]["toolSpec"]["name"]
        rule = _SERVICE.shape_for("ToolName").metadata
        assert re.fullmatch(rule["pattern"], name)
        assert rule["min"] <= len(name) <= rule["max"]

    def test_the_envelope_is_unwrapped_for_the_tool_too(self):
        envelope = {"name": "n", "strict": True, "schema": nullable_schema(44)}

        params = _build(_request(schema=envelope))

        assert params["toolConfig"]["tools"][0]["toolSpec"]["inputSchema"]["json"] == (
            nullable_schema(44)
        )

    def test_the_instruction_follows_the_callers_system_prompt(self):
        from text.core.structured_output import STRUCTURED_TOOL_INSTRUCTION

        params = _build(_request(schema=nullable_schema(44), system_prompt="Be brief."))

        assert params["system"] == [
            {"text": "Be brief."},
            {"text": STRUCTURED_TOOL_INSTRUCTION},
        ]

    def test_the_instruction_stands_alone_with_no_system_prompt(self):
        from text.core.structured_output import STRUCTURED_TOOL_INSTRUCTION

        params = _build(_request(schema=nullable_schema(44)))

        assert params["system"] == [{"text": STRUCTURED_TOOL_INSTRUCTION}]

    @pytest.mark.parametrize(
        "schema",
        [
            pytest.param(nullable_schema(16), id="16-unions"),
            pytest.param(optional_schema(12), id="12-optionals"),
        ],
    )
    def test_exactly_at_the_limit_stays_on_output_config(self, schema, unconstrained):
        params = _build(_request(schema=schema))

        assert "toolConfig" not in params
        assert "outputConfig" in params
        assert unconstrained == []

    def test_the_bedrock_limit_is_not_the_direct_apis(self):
        """24 optionals fit Anthropic's limit, and would wait 90 seconds for a refusal here."""
        assert "outputConfig" not in _build(_request(schema=optional_schema(24)))

    @pytest.mark.parametrize("response_format", [None, ResponseFormat(type="json")])
    def test_no_schema_means_no_constraint(self, response_format, unconstrained):
        params = _build(_request(response_format=response_format))

        assert "outputConfig" not in params
        assert "toolConfig" not in params
        assert unconstrained == []


class TestClaudeStreamOverTheLimits:
    """AC-6. A stream reads text deltas, so a tool answer there would arrive empty."""

    def test_no_tool_is_sent_and_it_is_recorded(self, unconstrained):
        params = _build(_request(schema=nullable_schema(44)), streaming=True)

        assert "toolConfig" not in params
        assert "outputConfig" not in params
        assert [event for event, _fields in unconstrained] == [UNCONSTRAINED_EVENT]

    async def test_the_real_stream_call_carries_no_tool(self, unconstrained):
        client = _stream_client()

        await _drain(_provider(client), _request(schema=nullable_schema(44)))

        assert "toolConfig" not in client.converse_stream.call_args.kwargs


class TestReadingTheAnswer:
    """AC-7. This was the empty-answer defect, on every family."""

    @pytest.mark.parametrize("model", [CLAUDE, OTHER])
    async def test_a_tool_answer_is_the_content(self, model):
        client = MagicMock()
        client.converse.return_value = _response(
            {"toolUse": {"toolUseId": "t", "name": "x", "input": {"a": "é"}}}
        )
        schema = nullable_schema(44)

        content, _reasoning, _stats = await _provider(client).generate(_request(model, schema))

        assert json.loads(content) == {"a": "é"}

    async def test_a_tool_answer_wins_over_text_around_it(self):
        client = MagicMock()
        client.converse.return_value = _response(
            {"text": "Here is the note."},
            {"toolUse": {"toolUseId": "t", "name": "x", "input": {"a": 1}}},
        )

        content, _reasoning, _stats = await _provider(client).generate(
            _request(schema=nullable_schema(44))
        )

        assert json.loads(content) == {"a": 1}

    async def test_text_json_is_the_content(self):
        client = MagicMock()
        client.converse.return_value = _response({"text": '{"assessment": "fine"}'})

        content, _reasoning, _stats = await _provider(client).generate(
            _request(schema=note_plan_schema())
        )

        assert content == '{"assessment": "fine"}'

    async def test_text_is_the_answer_when_the_model_did_not_call_the_tool(self):
        client = MagicMock()
        client.converse.return_value = _response({"text": "plain prose"})

        content, _reasoning, _stats = await _provider(client).generate(
            _request(schema=nullable_schema(44))
        )

        assert content == "plain prose"

    @pytest.mark.parametrize(
        "answer",
        [
            pytest.param({"text": '{"a": 1}'}, id="text"),
            pytest.param(
                {"toolUse": {"toolUseId": "t", "name": "x", "input": {"a": 1}}}, id="tool"
            ),
        ],
    )
    async def test_reasoning_before_the_answer_stays_in_reasoning(self, answer):
        client = MagicMock()
        client.converse.return_value = _response(
            {"reasoningContent": {"reasoningText": {"text": "thinking"}}}, answer
        )

        content, reasoning, _stats = await _provider(client).generate(
            _request(schema=nullable_schema(44))
        )

        assert json.loads(content) == {"a": 1}
        assert reasoning == "thinking"

    async def test_a_tool_block_nobody_offered_is_not_the_answer(self):
        client = MagicMock()
        client.converse.return_value = _response(
            {"text": "ok"}, {"toolUse": {"toolUseId": "t", "name": "x", "input": {"a": 1}}}
        )

        content, _reasoning, _stats = await _provider(client).generate(_request())

        assert content == "ok"


class TestGuardrailsSurvive:
    """AC-8. A guardrail is a tenant's safety control, so no route may lose it."""

    @pytest.mark.parametrize(
        "schema",
        [
            pytest.param(None, id="plain"),
            pytest.param(note_plan_schema(), id="output-config"),
            pytest.param(nullable_schema(44), id="tool"),
        ],
    )
    def test_the_guardrail_is_sent(self, schema):
        request = _request(schema=schema)
        override = request.provider_overrides["bedrock"].model_copy(
            update={"guardrail_id": "g-1", "guardrail_version": "2"}
        )
        request = request.model_copy(update={"provider_overrides": {"bedrock": override}})

        assert _build(request)["guardrailConfig"] == {
            "guardrailIdentifier": "g-1",
            "guardrailVersion": "2",
        }


class TestTheReadTimeout:
    """AC-9. botocore's 60 seconds is shorter than AWS's first schema compilation."""

    def test_the_client_waits_as_long_as_every_other_cloud_adapter(self):
        client = bedrock_module._bearer_client(
            "bedrock-runtime", token="not-a-real-token", region="us-east-1"
        )

        assert client.meta.config.read_timeout == PROVIDER_TIMEOUT_FLOOR_S
        assert client.meta.config.read_timeout >= 120

    def test_the_retry_setting_is_unchanged(self):
        client = bedrock_module._bearer_client(
            "bedrock-runtime", token="not-a-real-token", region="us-east-1"
        )

        assert client.meta.config.retries["total_max_attempts"] == 1


class TestTheSharedModule:
    """AC-10. Bedrock's limit is an argument, so the direct adapter's stays 24."""

    def test_the_default_limit_is_unchanged(self):
        from text.core.structured_output import constrainable_schema

        assert constrainable_schema(optional_schema(24)) is not None
        assert constrainable_schema(optional_schema(25)) is None

    def test_a_caller_may_name_a_lower_limit(self):
        from text.core.structured_output import constrainable_schema

        assert constrainable_schema(optional_schema(12), max_optional=12) is not None
        assert constrainable_schema(optional_schema(13), max_optional=12) is None

    def test_both_adapters_offer_the_same_tool(self):
        from text.core.structured_output import STRUCTURED_TOOL_INSTRUCTION, STRUCTURED_TOOL_NAME
        from text.providers import anthropic as anthropic_module

        assert STRUCTURED_TOOL_NAME == TOOL_NAME
        assert anthropic_module.STRUCTURED_TOOL_NAME == STRUCTURED_TOOL_NAME
        assert anthropic_module.STRUCTURED_TOOL_INSTRUCTION == STRUCTURED_TOOL_INSTRUCTION
