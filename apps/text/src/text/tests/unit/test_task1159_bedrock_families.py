"""TASK-1159 — structured output on the Bedrock families that are not Claude.

AWS's cards split these families three ways. Most take `outputConfig.textFormat` and have no tool on
`bedrock-runtime`. Nova has no text format and can be forced to a tool. Everything else gets a tool it
may decline, and no tool on a stream. The route is read from the id's namespace, so a model inside a
namespace that differs from its family is refused by AWS rather than handled here.
"""

from __future__ import annotations

import json
import re
from typing import Any
from unittest.mock import MagicMock

import botocore.session
import pytest
from botocore.validate import ParamValidator

from text.models.requests import GenerateRequest, ResponseFormat
from text.providers.bedrock import BedrockProvider
from text.tests.conftest import connected, stub_client

MISTRAL = "mistral.mistral-large-3-675b-instruct"
GPT = "global.openai.gpt-6.1-sol"
GPT_OSS = "openai.gpt-oss-120b-1:0"
NOVA = "us.amazon.nova-2-lite-v1:0"
LLAMA = "us.meta.llama4-maverick-17b-instruct-v1:0"
OPAQUE = "arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc123"
TOOL_NAME = "structured_output"
UNCONSTRAINED_EVENT = "text.structured_output.unconstrained"
SEEDED_TITLE = "Consultation Note — New / Referral Visit"
STRICT = {"text": {"format": {"strict": True}}}

_SERVICE = botocore.session.get_session().get_service_model("bedrock-runtime")


def required_schema() -> dict[str, Any]:
    return {
        "type": "object",
        "additionalProperties": False,
        "required": ["assessment"],
        "properties": {"assessment": {"type": "string"}},
    }


def envelope() -> dict[str, Any]:
    return {"name": "note_plan_sections_output", "strict": True, "schema": required_schema()}


def titled_schema() -> dict[str, Any]:
    return {"title": SEEDED_TITLE, **required_schema()}


def nullable_schema(count: int) -> dict[str, Any]:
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


def free_form_schema() -> dict[str, Any]:
    return {"type": "object", "properties": {"notes": {"type": "object"}}}


def _request(model: str, schema: dict[str, Any] | None = None, **overrides: Any) -> GenerateRequest:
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


def _tool(params: dict[str, Any]) -> dict[str, Any]:
    (tool,) = params["toolConfig"]["tools"]
    return tool["toolSpec"]


def _route(params: dict[str, Any]) -> str:
    if "outputConfig" in params:
        return "text_format"
    if "toolConfig" not in params:
        return "none"
    return "forced_tool" if "tool" in params["toolConfig"]["toolChoice"] else "auto_tool"


def _assert_valid_call(params: dict[str, Any], operation: str) -> None:
    shape = _SERVICE.operation_model(operation).input_shape
    report = ParamValidator().validate(params, shape)
    assert not report.has_errors(), report.generate_report()


@pytest.fixture
def unconstrained(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, dict[str, Any]]]:
    from text.core import structured_output

    seen: list[tuple[str, dict[str, Any]]] = []
    logger = MagicMock()
    logger.warning.side_effect = lambda event, **fields: seen.append((event, fields))
    monkeypatch.setattr(structured_output, "logger", logger)
    return seen


def _events(seen: list[tuple[str, dict[str, Any]]]) -> list[str]:
    return [event for event, _fields in seen]


class TestTheRouteIsReadFromTheId:
    """AC-1."""

    @pytest.mark.parametrize(
        "model_id",
        [
            MISTRAL,
            "us.mistral.pixtral-large-2502-v1:0",
            "deepseek.v3.2",
            "deepseek.v3-v1:0",
            "qwen.qwen3-32b-v1:0",
            "google.gemma-3-27b-it",
            "minimax.minimax-m2.5",
            "moonshot.kimi-k2-thinking",
            "moonshotai.kimi-k3",
            "nvidia.nemotron-super-3-120b",
            "zai.glm-5",
            "xai.grok-4.7",
            GPT,
            GPT_OSS,
            "us.openai.gpt-5.6-terra",
            "arn:aws:bedrock:us-east-1::foundation-model/mistral.mistral-large-3-675b-instruct",
            "arn:aws:bedrock:us-east-1:123456789012:inference-profile/global.openai.gpt-6.1-sol",
        ],
    )
    def test_a_text_format_family(self, model_id):
        assert _route(_build(_request(model_id, required_schema()))) == "text_format"

    @pytest.mark.parametrize(
        "model_id",
        [
            "amazon.nova-pro-v1:0",
            NOVA,
            "global.amazon.nova-2-lite-v1:0",
            "arn:aws:bedrock:us-east-1::foundation-model/amazon.nova-lite-v1:0",
        ],
    )
    def test_nova(self, model_id):
        assert _route(_build(_request(model_id, required_schema()))) == "forced_tool"

    @pytest.mark.parametrize(
        "model_id",
        [
            LLAMA,
            "meta.llama3-70b-instruct-v1:0",
            "cohere.command-r-v1:0",
            "ai21.jamba-1-5-large-v1:0",
            "writer.palmyra-x5-v1:0",
            "amazon.titan-text-express-v1",
            "test-model",
            OPAQUE,
            "arn:aws:bedrock:us-east-1:123456789012:provisioned-model/abc123",
            "my-openai.gpt-lookalike",
        ],
    )
    def test_everything_else(self, model_id):
        assert _route(_build(_request(model_id, required_schema()))) == "auto_tool"

    def test_the_id_a_connection_pins_is_the_one_read(self):
        request = _request("test-model", required_schema())
        request.provider_overrides["bedrock"].model = MISTRAL

        assert _route(_build(request)) == "text_format"


class TestTextFormatFamilies:
    """AC-2, AC-6."""

    @pytest.mark.parametrize("streaming", [False, True])
    @pytest.mark.parametrize("schema", [required_schema(), envelope()])
    def test_the_bare_schema_travels_as_a_string_and_no_tool_is_offered(self, schema, streaming):
        params = _build(_request(MISTRAL, schema), streaming=streaming)

        assert _sent_schema(params)["properties"] == {"assessment": {"type": "string"}}
        assert "toolConfig" not in params
        assert "additionalModelRequestFields" not in params

    def test_the_name_sent_is_not_the_template_title(self):
        params = _build(_request(MISTRAL, nullable_schema(2)))

        json_schema = params["outputConfig"]["textFormat"]["structure"]["jsonSchema"]
        assert json_schema["name"] == TOOL_NAME

    @pytest.mark.parametrize(
        ("operation", "streaming"), [("Converse", False), ("ConverseStream", True)]
    )
    def test_the_pinned_service_model_accepts_the_call(self, operation, streaming):
        _assert_valid_call(_build(_request(MISTRAL, envelope()), streaming=streaming), operation)

    @pytest.mark.parametrize("streaming", [False, True])
    @pytest.mark.parametrize(
        "schema", [nullable_schema(44), optional_schema(13), free_form_schema()]
    )
    def test_a_schema_it_cannot_take_runs_with_no_constraint(
        self, schema, streaming, unconstrained
    ):
        params = _build(_request(MISTRAL, schema), streaming=streaming)

        assert _route(params) == "none"
        assert "system" not in params
        assert _events(unconstrained) == [UNCONSTRAINED_EVENT]

    @pytest.mark.parametrize("schema", [nullable_schema(16), optional_schema(12)])
    def test_exactly_at_the_limit_stays_on_output_config(self, schema, unconstrained):
        assert _route(_build(_request(MISTRAL, schema))) == "text_format"
        assert unconstrained == []

    @pytest.mark.parametrize("response_format", [None, ResponseFormat(type="json")])
    def test_no_schema_means_no_constraint(self, response_format, unconstrained):
        params = _build(_request(MISTRAL, response_format=response_format))

        assert _route(params) == "none"
        assert unconstrained == []


class TestGpt:
    """AC-3, AC-4, AC-5."""

    def test_the_strict_field_travels_beside_the_schema(self):
        params = _build(_request(GPT, envelope()))

        assert params["additionalModelRequestFields"] == STRICT
        assert _sent_schema(params)["required"] == ["assessment"]
        _assert_valid_call(params, "Converse")

    def test_a_nullable_field_is_still_required_so_it_qualifies(self):
        assert _route(_build(_request(GPT, nullable_schema(11)))) == "text_format"

    def test_an_optional_field_cannot_be_strict(self, unconstrained):
        params = _build(_request(GPT, optional_schema(1)))

        assert _route(params) == "none"
        assert "additionalModelRequestFields" not in params
        assert _events(unconstrained) == [UNCONSTRAINED_EVENT]

    def test_a_stream_carries_no_constraint(self, unconstrained):
        params = _build(_request(GPT, envelope()), streaming=True)

        assert _route(params) == "none"
        assert "additionalModelRequestFields" not in params
        assert _events(unconstrained) == [UNCONSTRAINED_EVENT]

    @pytest.mark.parametrize("streaming", [False, True])
    def test_gpt_oss_is_held_to_the_schema_without_the_strict_field(self, streaming):
        params = _build(_request(GPT_OSS, envelope()), streaming=streaming)

        assert _route(params) == "text_format"
        assert "additionalModelRequestFields" not in params

    def test_gpt_oss_keeps_the_optional_limit_of_every_other_family(self):
        assert _route(_build(_request(GPT_OSS, optional_schema(12)))) == "text_format"


class TestNova:
    """AC-7, AC-8."""

    @pytest.mark.parametrize("streaming", [False, True])
    def test_one_forced_tool_with_only_the_allowed_root_keys(self, streaming, unconstrained):
        params = _build(_request(NOVA, titled_schema()), streaming=streaming)

        spec = _tool(params)
        assert spec["name"] == TOOL_NAME
        assert params["toolConfig"]["toolChoice"] == {"tool": {"name": TOOL_NAME}}
        assert spec["inputSchema"]["json"] == {
            "type": "object",
            "required": ["assessment"],
            "properties": {"assessment": {"type": "string"}},
        }
        assert "system" not in params
        assert unconstrained == []

    def test_keywords_below_the_root_are_left_alone(self):
        schema = nullable_schema(1)
        schema["properties"]["section_0"] = {
            "type": "object",
            "additionalProperties": False,
            "properties": {},
        }

        spec = _tool(_build(_request(NOVA, schema)))

        assert spec["inputSchema"]["json"]["properties"] == schema["properties"]

    @pytest.mark.parametrize(
        "schema",
        [
            {**required_schema(), "$defs": {"line": {"type": "string"}}},
            {**required_schema(), "definitions": {"line": {"type": "string"}}},
            {"$ref": "#/$defs/note", "$defs": {"note": required_schema()}},
            {"anyOf": [required_schema(), {"type": "null"}]},
            {"type": "array", "items": {"type": "string"}},
            {"properties": {"assessment": {"type": "string"}}},
        ],
    )
    @pytest.mark.parametrize("streaming", [False, True])
    def test_a_root_it_cannot_take_gets_no_tool(self, schema, streaming, unconstrained):
        params = _build(_request(NOVA, schema), streaming=streaming)

        assert _route(params) == "none"
        assert _events(unconstrained) == [UNCONSTRAINED_EVENT]

    @pytest.mark.parametrize(
        ("operation", "streaming"), [("Converse", False), ("ConverseStream", True)]
    )
    def test_the_pinned_service_model_accepts_the_call(self, operation, streaming):
        _assert_valid_call(_build(_request(NOVA, envelope()), streaming=streaming), operation)


def _nova_stream(*deltas: dict[str, Any]) -> MagicMock:
    client = MagicMock()
    client.converse_stream.return_value = {
        "stream": iter(
            [
                {
                    "contentBlockStart": {
                        "start": {"toolUse": {"toolUseId": "t", "name": TOOL_NAME}}
                    }
                },
                *[{"contentBlockDelta": {"delta": delta}} for delta in deltas],
                {"contentBlockStop": {}},
                {"messageStop": {"stopReason": "tool_use"}},
                {"metadata": {"usage": {"inputTokens": 1, "outputTokens": 1}}},
            ]
        )
    }
    return client


async def _drain(client: MagicMock, request: GenerateRequest) -> list[Any]:
    provider = BedrockProvider()
    stub_client(provider, client)
    return [chunk async for chunk in provider.generate_stream(request)]


class TestReadingAToolAnswerFromAStream:
    """AC-9."""

    async def test_the_fragments_are_the_answer(self):
        client = _nova_stream(
            {"toolUse": {"input": '{"assess'}}, {"toolUse": {"input": 'ment": "ok"}'}}
        )

        chunks = await _drain(client, _request(NOVA, required_schema()))

        content = "".join(chunk.content for chunk in chunks if chunk.type == "chunk")
        assert json.loads(content) == {"assessment": "ok"}

    async def test_the_first_fragment_is_the_first_token(self):
        client = _nova_stream({"toolUse": {"input": "{}"}})

        chunks = await _drain(client, _request(NOVA, required_schema()))

        (usage,) = [chunk for chunk in chunks if chunk.type == "usage"]
        assert usage.data["ttft_ms"] is not None

    async def test_text_and_reasoning_read_as_they_did(self):
        client = _nova_stream(
            {"reasoningContent": {"text": "thinking"}},
            {"text": "before"},
            {"toolUse": {"input": "{}"}},
        )

        chunks = await _drain(client, _request(NOVA, required_schema()))

        assert [(c.type, c.content) for c in chunks if c.type in {"chunk", "reasoning"}] == [
            ("reasoning", "thinking"),
            ("chunk", "before"),
            ("chunk", "{}"),
        ]

    async def test_a_tool_nobody_offered_is_not_the_answer(self):
        client = _nova_stream({"toolUse": {"input": "{}"}}, {"text": "ok"})

        chunks = await _drain(client, _request(MISTRAL, required_schema()))

        assert [c.content for c in chunks if c.type == "chunk"] == ["ok"]


class TestTheDefaultRoute:
    """AC-10."""

    @pytest.mark.parametrize("model_id", [LLAMA, OPAQUE, "cohere.command-r-v1:0", "test-model"])
    def test_one_auto_tool_is_offered_and_recorded(self, model_id, unconstrained):
        params = _build(_request(model_id, envelope(), system_prompt="Be brief."))

        spec = _tool(params)
        assert spec["name"] == TOOL_NAME
        assert spec["inputSchema"]["json"] == required_schema()
        assert params["toolConfig"]["toolChoice"] == {"auto": {}}
        assert params["system"][0] == {"text": "Be brief."}
        assert TOOL_NAME in params["system"][1]["text"]
        assert _events(unconstrained) == [UNCONSTRAINED_EVENT]
        _assert_valid_call(params, "Converse")

    @pytest.mark.parametrize("model_id", [LLAMA, OPAQUE, "writer.palmyra-x5-v1:0"])
    def test_a_stream_carries_no_tool(self, model_id, unconstrained):
        params = _build(_request(model_id, envelope()), streaming=True)

        assert _route(params) == "none"
        assert "system" not in params
        assert _events(unconstrained) == [UNCONSTRAINED_EVENT]

    def test_no_schema_means_no_tool(self, unconstrained):
        assert _route(_build(_request(LLAMA))) == "none"
        assert unconstrained == []


class TestAToolIsAlwaysLegal:
    """AC-11."""

    @pytest.mark.parametrize("model_id", [NOVA, LLAMA, OPAQUE])
    @pytest.mark.parametrize("schema", [titled_schema(), envelope()])
    def test_the_name_and_the_schema(self, model_id, schema):
        spec = _tool(_build(_request(model_id, schema)))

        tool_name = _SERVICE.shape_for("ToolName")
        assert re.fullmatch(tool_name.metadata["pattern"], spec["name"])
        assert len(spec["name"]) <= tool_name.metadata["max"]
        assert spec["inputSchema"]["json"]["type"] == "object"


class TestWhatStaysTheSame:
    """AC-12."""

    @pytest.mark.parametrize("model_id", [MISTRAL, GPT, NOVA, LLAMA, OPAQUE])
    @pytest.mark.parametrize("streaming", [False, True])
    def test_sampling_and_the_guardrail_survive_every_route(self, model_id, streaming):
        request = _request(model_id, required_schema(), temperature=0.2, top_p=0.8, max_tokens=500)
        request.provider_overrides["bedrock"].guardrail_id = "gr-1"
        request.provider_overrides["bedrock"].guardrail_version = "3"

        params = _build(request, streaming=streaming)

        assert params["inferenceConfig"] == {"temperature": 0.2, "maxTokens": 500, "topP": 0.8}
        assert params["guardrailConfig"] == {
            "guardrailIdentifier": "gr-1",
            "guardrailVersion": "3",
        }
