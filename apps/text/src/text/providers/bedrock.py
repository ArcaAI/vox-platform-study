"""AWS Bedrock LLM provider — uses boto3 + asyncio.to_thread for async compat."""

from __future__ import annotations

import asyncio
import base64
import json
import re
import time
from collections.abc import AsyncIterator, Mapping
from typing import TYPE_CHECKING, Any, Literal

import boto3
import botocore.session
import structlog
from botocore.config import Config as BotocoreConfig
from botocore.tokens import FrozenAuthToken

from text.core.connection import resolve_connection
from text.core.defaults import (
    record_dropped_penalties,
    record_dropped_sampling,
    resolve_request_defaults,
)
from text.core.exceptions import InputValidationError, ProviderConnectionMissingError
from text.core.reasoning import ReasoningSupport, record_unsupported_posture
from text.core.runtime_defaults import PROVIDER_TIMEOUT_FLOOR_S
from text.core.structured_output import (
    BEDROCK_MAX_OPTIONAL_PARAMETERS,
    STRUCTURED_TOOL_INSTRUCTION,
    STRUCTURED_TOOL_NAME,
    bare_schema,
    constrainable_schema,
    record_unconstrained,
)
from text.core.telemetry import get_tracer
from text.models.provider import ProviderInfo
from text.models.requests import GenerateRequest, ImageContentPart, ProviderOverride
from text.models.stats import GenerationStats, stats_from_bedrock
from text.models.stream import StreamChunk
from text.providers.base import CredentialPosture, require_model
from text.providers.clients import CLIENT_CACHE, client_key
from text.providers.pool import (
    bedrock_stream_executor,
    current_byte_counts,
    run_in_bedrock_executor,
    with_byte_counts,
)

if TYPE_CHECKING:
    from opentelemetry.trace import Tracer

logger = structlog.get_logger(__name__)

# Bedrock Converse ``ImageBlock.format`` — the vendor's closed enum.
_BEDROCK_IMAGE_FORMATS: dict[str, str] = {
    "image/png": "png",
    "image/jpeg": "jpeg",
    "image/jpg": "jpeg",
    "image/gif": "gif",
    "image/webp": "webp",
}


# TASK-1158 — the vendor namespace in AWS's own id grammar, `[geo.]<provider>.<model>`, also found at
# the end of a foundation-model or inference-profile ARN. It is a wire fact, like the image formats
# above, and names no model, so a new Claude needs no change here. The id itself stays configuration
# on `AiModel`. An application inference profile or provisioned-model ARN shows no namespace, so it
# reads as not Claude and keeps its sampling parameters.
_CLAUDE_NAMESPACE = re.compile(r"(?:^|/)(?:[a-z0-9-]+\.)?anthropic\.")

# TASK-1159 — how a family takes a schema on `bedrock-runtime`, from AWS's model cards. These are
# wire facts in the same id grammar. Older models inside a namespace can differ from the family, and
# AWS refuses them rather than this adapter guessing (OD-1). Any id not named here gets a tool it may
# decline: `tool` is documented only for Claude 3 and Nova, and most text-format families have no
# tool on this endpoint at all.
_TEXT_FORMAT_NAMESPACE = re.compile(
    r"(?:^|/)(?:[a-z0-9-]+\.)?"
    r"(?:deepseek|google|minimax|mistral|moonshot|moonshotai|nvidia|openai|qwen|xai|zai)\."
)
_NOVA_NAMESPACE = re.compile(r"(?:^|/)(?:[a-z0-9-]+\.)?amazon\.nova-")
# The GPT cards require `text.format.strict` and every field in `required`, and all but GPT-6.1 Sol
# name non-streaming calls only. `gpt-oss` has none of those rules.
_GPT_NAMESPACE = re.compile(r"(?:^|/)(?:[a-z0-9-]+\.)?openai\.gpt-(?!oss)")
_GPT_STRICT_FIELDS = {"text": {"format": {"strict": True}}}

# Nova allows only these at the root of a tool schema. The rest can go without changing what the
# schema asks for, while a root keyword that holds structure cannot, so that schema gets no tool.
_NOVA_ROOT_KEYS = frozenset({"type", "properties", "required"})
_NOVA_DROPPABLE_ROOT_KEYS = frozenset({"$schema", "additionalProperties", "description", "title"})


def _is_claude(model_id: str | None) -> bool:
    return bool(model_id and _CLAUDE_NAMESPACE.search(model_id))


def _nova_tool_schema(schema: dict[str, Any]) -> dict[str, Any] | None:
    """``schema`` with only the root keys Nova allows, or ``None`` when that would change it."""
    if schema.get("type") != "object" or set(schema) - _NOVA_ROOT_KEYS - _NOVA_DROPPABLE_ROOT_KEYS:
        return None
    return {key: value for key, value in schema.items() if key in _NOVA_ROOT_KEYS}


def _bedrock_image_block(part: ImageContentPart) -> dict[str, Any]:
    fmt = _BEDROCK_IMAGE_FORMATS.get(part.media_type.lower())
    if fmt is None:
        raise InputValidationError(
            f"Bedrock does not support image media type '{part.media_type}' — "
            f"supported: {sorted(set(_BEDROCK_IMAGE_FORMATS.values()))}."
        )
    return {"image": {"format": fmt, "source": {"bytes": base64.b64decode(part.data)}}}


def _get_tracer() -> Tracer:
    return get_tracer(__name__)


class _StaticBearerTokenProvider:
    """A botocore token provider that always resolves to one fixed token.

    A tenant's BYO Bedrock credential is a single ``api_key`` string — the
    AWS "Bedrock API key" bearer-token auth, not a SigV4 access/secret key
    pair — so overriding it means handing botocore a token *provider*, not a
    static credential. Scoped to a dedicated ``botocore.session.Session``
    built fresh per request (never the process-wide default session or an
    env var), so two tenants' overrides on concurrent requests can never
    race each other.
    """

    def __init__(self, token: str) -> None:
        self._token = token

    def load_token(self, **_kwargs: Any) -> FrozenAuthToken:
        return FrozenAuthToken(token=self._token)


# ── Network bytes without a transport to hook (TASK-959 §4.1) ────────────────
#
# Every other adapter in this service reaches its vendor through
# `pooled_http_client`, so `providers/pool.py`'s transport counts its bytes.
# Bedrock is botocore, not httpx, and it never will be on that pool — so it gets
# the equivalent from botocore's OWN event system, credited into the same
# per-request record the pooled transport uses.
#
# `before-send` carries the prepared request, whose `body` is the serialized
# JSON. `response-received` carries a response dict whose `body` is the response
# BYTES for a normal operation — and, for an operation with a streaming output
# shape (`converse_stream`), the UNREAD event stream. Reading that to size it
# would consume the generation, so it is not read: the request is counted, the
# response is not, and `usage_detail` answers `response_bytes: None` rather than
# a zero that would read as "the vendor sent nothing". That is §4.2's documented
# blind spot, stated where it is created.
#
# The hooks are registered on the CLIENT, which is cached and shared by every
# request on the same (region, credential) — so registration happens once, in the
# factory, and attribution comes from the contextvar, which `with_byte_counts`
# carries into the Bedrock worker thread the SDK actually runs on.

#: Botocore event prefixes, wildcard over every operation of the service: one
#: registration covers `Converse` and `ConverseStream` and anything added later.
_BEFORE_SEND_EVENT = "before-send.bedrock-runtime"
_RESPONSE_RECEIVED_EVENT = "response-received.bedrock-runtime"


def _count_request_bytes(request: Any = None, **_kwargs: Any) -> None:
    """Count the prepared request's body. MUST return ``None``.

    A `before-send` handler that returns anything else REPLACES the HTTP call
    with its return value (that is how botocore's stubber works), so a metering
    hook that accidentally returned a truthy value would silently stop every
    Bedrock generation from reaching AWS.
    """
    counts = current_byte_counts()
    if counts is None:
        return
    body = getattr(request, "body", None)
    counts.add_request(len(body) if isinstance(body, (bytes, bytearray)) else 0)


def _count_response_bytes(response_dict: Any = None, **_kwargs: Any) -> None:
    """Count the response body when it is bytes; never consume a stream."""
    counts = current_byte_counts()
    if counts is None or not isinstance(response_dict, dict):
        return
    body = response_dict.get("body")
    if isinstance(body, (bytes, bytearray)):
        counts.add_response(len(body))
        return
    # A streaming body. `Content-Length` is absent on a chunked event stream, so
    # this is the non-streaming-but-not-buffered case, not a second guess at the
    # stream's size.
    headers = response_dict.get("headers") or {}
    declared = headers.get("content-length") if hasattr(headers, "get") else None
    try:
        if declared is not None:
            counts.add_response(max(0, int(declared)))
    except (TypeError, ValueError):
        return


def _register_byte_hooks(client: Any) -> Any:
    """Attach the byte hooks to one freshly built client, and return it."""
    client.meta.events.register(_BEFORE_SEND_EVENT, _count_request_bytes)
    client.meta.events.register(_RESPONSE_RECEIVED_EVENT, _count_response_bytes)
    return client


def _bearer_client(
    service: Literal["bedrock-runtime", "bedrock"], *, token: str, region: str
) -> Any:
    """A boto3 client bound to ONE explicit bearer token.

    Every Bedrock client in this module is built here, platform and tenant alike,
    so there is exactly one construction site and it always takes a credential.
    The session is dedicated (never the process-wide default session), so two
    tenants' concurrent requests can never race each other's token.
    """
    session = botocore.session.Session()
    # botocore-stubs doesn't type this private attribute.
    session._components.register_component(  # type: ignore[attr-defined]
        "token_provider", _StaticBearerTokenProvider(token)
    )
    return _register_byte_hooks(
        boto3.Session(botocore_session=session).client(
            service,
            region_name=region,
            # TASK-1150 OD-16: botocore's own default is up to 5 attempts, and `/generate` is the
            # one retry layer.
            # TASK-1158: botocore's default of 60 seconds is shorter than a first schema compilation
            # and many a non-streamed note.
            config=BotocoreConfig(
                signature_version="bearer",
                read_timeout=PROVIDER_TIMEOUT_FLOOR_S,
                retries={"total_max_attempts": 1, "mode": "standard"},
            ),
        )
    )


class BedrockProvider:
    """AWS Bedrock provider using boto3 converse / converse_stream APIs."""

    credential_posture = CredentialPosture.BYOK

    # TASK-970 — UNSUPPORTED, and that is a property of the CONVERSE API, not an
    # oversight. Verified against the pinned service model (botocore==1.43.72,
    # `bedrock-runtime/2023-09-30`): `ConverseRequest` has no reasoning member at
    # all. The only route is `additionalModelRequestFields`, a free-form
    # `Document` passed straight through to the UNDERLYING model's own
    # vocabulary — which differs by family and generation (`reasoning_config` on
    # Claude 3.7, `thinking` on Sonnet 4 / adaptive on Opus), and where a key the
    # family does not know is a ValidationException, i.e. a FAILED generation.
    # A normalized posture cannot be rendered safely here, so it is recorded and
    # the call proceeds — the owner decision, and the opposite of today's silent
    # drop. Enabling it needs the bound model to declare its own family
    # vocabulary first.
    #
    # TASK-1158 — true of reasoning, not of effort: pinned botocore also has
    # `outputConfig.effort`. Nothing renders it yet, so thinking stays each
    # model's default and shares `maxTokens` with the answer.
    reasoning_support = ReasoningSupport.UNSUPPORTED
    reasoning_parameter = None
    reasoning_effort_parameter = None

    def __init__(self) -> None:
        """No configuration, and NO AMBIENT CREDENTIAL CHAIN.

        The credential AND the region both arrive per request as a
        gateway-resolved ``ProviderOverride``. There is no shared client, so
        every request builds its own bearer-token client and two tenants can
        never race on one.

        This adapter used to hold a bare `boto3.client("bedrock-runtime", ...)`,
        which resolves credentials from `AWS_ACCESS_KEY_ID` / `AWS_PROFILE` / EC2
        instance metadata — a working PLATFORM identity that appeared in no env
        file, no `turbo.json` and no registry, on which every tenant's traffic
        silently ran. Removing the config field is what makes that unreachable:
        there is no longer any path to a client built without an explicit token.
        """

    def _resolve_model(self, request: GenerateRequest) -> str | None:
        """The caller-supplied model is authoritative; a connection MAY pin it."""
        override = self._resolve_override(request)
        if override is not None and override.model:
            return override.model
        return request.model

    def _resolve_override(self, request: GenerateRequest) -> ProviderOverride | None:
        """The connection the gateway resolved for THIS request's provider."""
        return resolve_connection(request)

    def _client_for(self, request: GenerateRequest) -> Any:
        """Request-scoped, fail-closed bearer-token client."""
        override = self._resolve_override(request)
        if override is None:
            raise ProviderConnectionMissingError(
                "No AWS Bedrock connection resolved. Bedrock is BYOK-only: "
                "configure a tenant Bedrock credential, or the platform "
                "(SYSTEM-tenant) connection, in the provider-connection plane. "
                "There is no env fallback and no ambient AWS credential chain.",
                provider="bedrock",
            )
        region = (override.region or "").strip()
        if not region:
            raise ProviderConnectionMissingError(
                "No AWS region on the resolved Bedrock connection. A Bedrock "
                "client is bound to a region, so it travels with the credential "
                "on the AiProviderConnection row.",
                provider="bedrock",
            )
        token = override.api_key.get_secret_value()
        # Region is part of the identity: a boto3 client is bound to one, so the
        # same credential in two regions is two clients.
        key = client_key("bedrock", region, token)
        return CLIENT_CACHE.get_or_create(
            key,
            lambda: _bearer_client("bedrock-runtime", token=token, region=region),
        )

    def _build_converse_params(
        self, request: GenerateRequest, *, streaming: bool = False
    ) -> dict[str, Any]:
        resolved = resolve_request_defaults(request)
        model = self._resolve_model(request)
        claude = _is_claude(model)
        content: list[dict[str, Any]] = [{"text": request.prompt}]
        for image in request.image_parts():
            content.append(_bedrock_image_block(image))
        params: dict[str, Any] = {
            "modelId": model,
            "messages": [{"role": "user", "content": content}],
            "inferenceConfig": (
                {"maxTokens": resolved["max_tokens"]}
                if claude
                else {
                    "temperature": resolved["temperature"],
                    "maxTokens": resolved["max_tokens"],
                    "topP": resolved["top_p"],
                }
            ),
        }
        if request.system_prompt:
            params["system"] = [{"text": request.system_prompt}]

        if claude:
            # TASK-1158 — DROPPED, logged, as on the direct adapter (TASK-1155). Current Claude
            # models refuse these, and there is no replacement.
            record_dropped_sampling(request, provider="bedrock", model=model)
        self._apply_output(params, request, streaming=streaming)

        # An AWS Bedrock Guardrail belongs to the AWS ACCOUNT the request
        # authenticates against, so it travels with that account's credential on
        # the connection row — never as a process-wide `TEXT_BEDROCK_GUARDRAIL_ID`
        # that would apply one tenant's guardrail to every other tenant's traffic.
        override = self._resolve_override(request)
        if override is not None and override.guardrail_id:
            params["guardrailConfig"] = {
                "guardrailIdentifier": override.guardrail_id,
                "guardrailVersion": override.guardrail_version or "DRAFT",
            }

        record_unsupported_posture(request, provider="bedrock", model=self._resolve_model(request))
        # TASK-1001 OD-10 — DROPPED, logged, for the same reason as the posture
        # above. Converse `InferenceConfiguration` is exactly maxTokens /
        # temperature / topP / stopSequences (pinned botocore==1.43.72,
        # `bedrock-runtime/2023-09-30`); a penalty could only ride
        # `additionalModelRequestFields` in the underlying family's own
        # vocabulary, where an unknown key is a ValidationException.
        record_dropped_penalties(resolved, provider="bedrock", model=self._resolve_model(request))

        return params

    def _apply_output(
        self, params: dict[str, Any], request: GenerateRequest, *, streaming: bool
    ) -> None:
        """Hold the model to a ``json_schema`` by the route its family takes."""
        schema = bare_schema(request.response_format)
        if schema is None:
            return
        model = params["modelId"] or ""
        if _is_claude(model):
            self._apply_claude_output(params, schema, streaming=streaming)
        elif _TEXT_FORMAT_NAMESPACE.search(model):
            self._apply_text_format_output(params, schema, streaming=streaming)
        elif _NOVA_NAMESPACE.search(model):
            self._apply_nova_output(params, schema)
        else:
            self._offer_tool(params, schema, streaming=streaming)

    def _apply_claude_output(
        self, params: dict[str, Any], schema: dict[str, Any], *, streaming: bool
    ) -> None:
        """The route is decided by the schema, as on the direct adapter. Forcing the tool is
        refused."""
        constrained = constrainable_schema(schema, max_optional=BEDROCK_MAX_OPTIONAL_PARAMETERS)
        if constrained is None:
            self._offer_tool(params, schema, streaming=streaming)
        else:
            params["outputConfig"] = self._text_format(constrained)

    def _apply_text_format_output(
        self, params: dict[str, Any], schema: dict[str, Any], *, streaming: bool
    ) -> None:
        """No tool to fall back to here: most of these families have none on this endpoint."""
        gpt = bool(_GPT_NAMESPACE.search(params["modelId"]))
        constrained = (
            None
            if gpt and streaming
            else constrainable_schema(
                schema, max_optional=0 if gpt else BEDROCK_MAX_OPTIONAL_PARAMETERS
            )
        )
        if constrained is None:
            record_unconstrained(provider="bedrock", model=params["modelId"])
            return
        params["outputConfig"] = self._text_format(constrained)
        if gpt:
            params["additionalModelRequestFields"] = _GPT_STRICT_FIELDS

    def _apply_nova_output(self, params: dict[str, Any], schema: dict[str, Any]) -> None:
        tool_schema = _nova_tool_schema(schema)
        if tool_schema is None:
            record_unconstrained(provider="bedrock", model=params["modelId"])
            return
        params["toolConfig"] = self._tool_config(
            tool_schema, {"tool": {"name": STRUCTURED_TOOL_NAME}}
        )

    def _offer_tool(
        self, params: dict[str, Any], schema: dict[str, Any], *, streaming: bool
    ) -> None:
        """One tool the model may decline, so the system prompt asks for it. A stream gets none:
        several cards refuse a tool there, and text deltas would arrive empty."""
        record_unconstrained(provider="bedrock", model=params["modelId"])
        if streaming:
            return
        params["toolConfig"] = self._tool_config(schema, {"auto": {}})
        params["system"] = [*params.get("system", []), {"text": STRUCTURED_TOOL_INSTRUCTION}]

    @staticmethod
    def _text_format(constrained: dict[str, Any]) -> dict[str, Any]:
        return {
            "textFormat": {
                "type": "json_schema",
                "structure": {
                    "jsonSchema": {
                        "schema": json.dumps(constrained),
                        "name": STRUCTURED_TOOL_NAME,
                    }
                },
            }
        }

    @staticmethod
    def _tool_config(schema: dict[str, Any], tool_choice: dict[str, Any]) -> dict[str, Any]:
        return {
            "tools": [
                {
                    "toolSpec": {
                        "name": STRUCTURED_TOOL_NAME,
                        "description": "Structured output schema",
                        "inputSchema": {"json": schema},
                    }
                }
            ],
            "toolChoice": tool_choice,
        }

    @staticmethod
    def _extract(blocks: list[dict[str, Any]], *, tool_offered: bool) -> tuple[str, str]:
        """Return (content, reasoning). An offered tool's input is the answer when it was called."""
        # ReasoningContentBlockOutputTypeDef nests the text under "reasoningText"
        # (unlike the streaming delta variant, which has a flat "text" field).
        reasoning = "".join(
            block.get("reasoningContent", {}).get("reasoningText", {}).get("text", "")
            for block in blocks
        )
        if tool_offered:
            for block in blocks:
                if "toolUse" in block:
                    return json.dumps(block["toolUse"].get("input")), reasoning
        return "".join(block.get("text", "") for block in blocks), reasoning

    @staticmethod
    def _span_attributes(
        operation: str, model: str, resolved: Mapping[str, float | int]
    ) -> dict[str, Any]:
        attributes: dict[str, Any] = {
            "gen_ai.system": "aws_bedrock",
            "gen_ai.request.model": model,
            "gen_ai.operation.name": operation,
            "gen_ai.request.max_tokens": resolved["max_tokens"],
        }
        # A span must not claim a value that never reached the model.
        if not _is_claude(model):
            attributes["gen_ai.request.temperature"] = resolved["temperature"]
        return attributes

    async def generate(self, request: GenerateRequest) -> tuple[str, str, GenerationStats]:
        resolved = resolve_request_defaults(request)
        resolved_model = require_model(self._resolve_model(request), provider="bedrock")
        with _get_tracer().start_as_current_span(
            "gen_ai.generate",
            attributes=self._span_attributes("generate", resolved_model, resolved),
        ) as span:
            params = self._build_converse_params(request)
            client = self._client_for(request)
            start = time.monotonic()
            # Same boundary as the streaming path below, for the same reason:
            # `asyncio.to_thread` runs on the DEFAULT executor, and a
            # non-streaming Bedrock generation holds its thread for the whole
            # generation — seconds, not milliseconds. Bedrock's blocking work
            # draws on Bedrock's own budget or it draws on everyone's.
            response = await run_in_bedrock_executor(lambda: client.converse(**params))
            total_ms = int((time.monotonic() - start) * 1000)

            stop_reason = response.get("stopReason", "")
            if stop_reason == "guardrail_intervened":
                logger.warning(
                    "bedrock.guardrail_intervened",
                    model=params["modelId"],
                    guardrail_id=params.get("guardrailConfig", {}).get("guardrailIdentifier"),
                )

            content, reasoning = self._extract(
                response["output"]["message"]["content"], tool_offered="toolConfig" in params
            )

            raw_usage: dict[str, Any] = dict(response.get("usage", {}))
            stats = stats_from_bedrock(
                provider="bedrock",
                model=resolved_model,
                usage=raw_usage,
                stop_reason=stop_reason,
                total_ms=total_ms,
                engine_native={"usage": raw_usage, "stopReason": stop_reason},
            )
            span.set_attribute("gen_ai.usage.input_tokens", stats.prompt_tokens)
            span.set_attribute("gen_ai.usage.output_tokens", stats.predicted_tokens)
            span.set_attribute("gen_ai.response.finish_reason", stop_reason or "stop")
            return content, reasoning, stats

    async def generate_stream(self, request: GenerateRequest) -> AsyncIterator[StreamChunk]:
        resolved = resolve_request_defaults(request)
        resolved_model = require_model(self._resolve_model(request), provider="bedrock")
        with _get_tracer().start_as_current_span(
            "gen_ai.generate_stream",
            attributes=self._span_attributes("generate_stream", resolved_model, resolved),
        ) as span:
            params = self._build_converse_params(request, streaming=True)
            client = self._client_for(request)

            loop = asyncio.get_running_loop()
            queue: asyncio.Queue[Any] = asyncio.Queue()
            _SENTINEL = object()

            def _iterate_stream() -> None:
                """Run in thread — iterates boto3 sync stream, pushes to queue."""
                try:
                    response = client.converse_stream(**params)
                    for event in response["stream"]:
                        loop.call_soon_threadsafe(queue.put_nowait, event)
                    loop.call_soon_threadsafe(queue.put_nowait, _SENTINEL)
                except Exception as exc:
                    loop.call_soon_threadsafe(queue.put_nowait, exc)

            # NOT the default executor (B-3). `_iterate_stream` holds its thread
            # for the ENTIRE stream, not for one call, so on asyncio's default
            # pool (`min(32, cpu + 4)`) roughly 32 concurrent Bedrock generations
            # stall every other `asyncio.to_thread` caller in the process — a
            # ceiling Bedrock imposes on everybody else. The dedicated pool is
            # sized from the same control-plane `maxConcurrent` that bounds this
            # provider's semaphore, so it is never the binding constraint and
            # never anyone else's problem. See `providers/pool.py`.
            thread_future = loop.run_in_executor(
                bedrock_stream_executor(),
                # TASK-959 — the botocore hooks fire on THIS thread, and
                # `run_in_executor` carries no context into it.
                with_byte_counts(_iterate_stream),
            )

            # DRAIN to completion (AD-1): the ``messageStop`` (stopReason) event
            # arrives BEFORE the ``metadata`` (usage) event, so yielding ``done``
            # at ``messageStop`` emits done→usage (wrong order) and drops usage
            # from the stats. Accumulate stop reason + usage across the whole
            # stream, measure TTFT at the first content/reasoning delta, then emit
            # ONE ``usage`` chunk (full AD-1 stats) followed by ``done``.
            start = time.monotonic()
            ttft_ms: int | None = None
            stop_reason: str | None = None
            raw_usage: dict[str, Any] = {}
            tool_offered = "toolConfig" in params
            try:
                while True:
                    event = await queue.get()
                    if event is _SENTINEL:
                        break
                    if isinstance(event, Exception):
                        raise event

                    if "contentBlockDelta" in event:
                        delta = event["contentBlockDelta"]["delta"]
                        reasoning_text = delta.get("reasoningContent", {}).get("text", "")
                        if reasoning_text:
                            if ttft_ms is None:
                                ttft_ms = int((time.monotonic() - start) * 1000)
                            yield StreamChunk(type="reasoning", content=reasoning_text)
                        text = delta.get("text", "")
                        if not text and tool_offered:
                            # TASK-1159 — the input arrives as string fragments of the JSON.
                            text = delta.get("toolUse", {}).get("input", "")
                        if text:
                            if ttft_ms is None:
                                ttft_ms = int((time.monotonic() - start) * 1000)
                            yield StreamChunk(type="chunk", content=text)
                    elif "messageStop" in event:
                        stop_reason = event["messageStop"].get("stopReason", stop_reason)
                        if stop_reason == "guardrail_intervened":
                            # Parity with `generate()`. A guardrail intervention
                            # reaches the streaming path through the very same
                            # `stopReason` field, and it is a safety event: it
                            # must be as visible in the logs for a streamed
                            # generation as for a synchronous one.
                            logger.warning(
                                "bedrock.guardrail_intervened",
                                model=params["modelId"],
                                guardrail_id=params.get("guardrailConfig", {}).get(
                                    "guardrailIdentifier"
                                ),
                            )
                    elif "metadata" in event:
                        raw_usage = event["metadata"].get("usage", {}) or {}
            finally:
                await thread_future

            total_ms = int((time.monotonic() - start) * 1000)
            stats = stats_from_bedrock(
                provider="bedrock",
                model=resolved_model,
                usage=raw_usage,
                stop_reason=stop_reason,
                total_ms=total_ms,
                ttft_ms=ttft_ms,
                engine_native=(
                    {"usage": raw_usage, "stopReason": stop_reason}
                    if raw_usage or stop_reason
                    else None
                ),
            )
            if raw_usage:
                span.set_attribute("gen_ai.usage.input_tokens", raw_usage.get("inputTokens", 0))
                span.set_attribute("gen_ai.usage.output_tokens", raw_usage.get("outputTokens", 0))
            span.set_attribute("gen_ai.response.finish_reason", stop_reason or "stop")
            yield StreamChunk(type="usage", data=stats.model_dump())
            # The terminal frame reports the reason the STATS beside it report.
            # ``MessageStopEvent.stopReason`` is REQUIRED by the ConverseStream
            # contract, so a stream that ended without a ``messageStop`` did not
            # finish — substituting the literal ``"stop"`` here billed and
            # audited a truncated generation as a complete one, while the very
            # same frame's stats said ``"other"``. The two must never disagree.
            yield StreamChunk(type="done", data={"finish_reason": stop_reason or stats.stop_reason})

    async def health_check(self) -> bool:
        """Nothing to probe: credential and region are per request, so there is
        no process-level AWS account to reach.

        Returns True — "no negative evidence". `PoolHealthTracker` acts only on a
        POSITIVELY known-unhealthy result (`services/pool_health.py`).
        """
        return True

    async def get_info(self) -> ProviderInfo:
        """Adapter capabilities only — no probe.

        Listing Bedrock foundation models requires an AWS account to list them
        IN, and this process has none: the account arrives per request. The model
        catalogue comes from `AiModel` on the gateway.
        """
        return ProviderInfo(
            name="bedrock",
            display_name="AWS Bedrock",
            status="unavailable",
            default_model="",
            models=[],
            supports_streaming=True,
            supports_vision=True,
        )
