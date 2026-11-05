"""Anthropic (Claude Messages API) LLM provider — first-class tenant-BYO provider.

Maps Text's ``generate``/``generate_stream`` contract onto the Anthropic Messages
API. The credential arrives per request as a gateway-injected
``ProviderOverride`` (tenant BYO key); this adapter mirrors the request-scoped,
override-wins client pattern of ``azure_openai.py``/``bedrock.py`` with a plain
``AsyncAnthropic`` client.
"""

from __future__ import annotations

import json
import time
from collections.abc import AsyncIterator
from typing import TYPE_CHECKING, Any

import structlog
from anthropic import AsyncAnthropic, BadRequestError

from text.core.connection import resolve_connection
from text.core.defaults import (
    record_dropped_penalties,
    record_dropped_sampling,
    resolve_request_defaults,
)
from text.core.exceptions import (
    ProviderConnectionMissingError,
    ProviderCredentialsError,
)
from text.core.reasoning import (
    REASON_EFFORT_NOT_EXPRESSIBLE,
    REASON_OFF_NOT_EXPRESSIBLE,
    ReasoningSupport,
    posture_to_render,
    record_unenforceable,
)
from text.core.runtime_defaults import PROVIDER_TIMEOUT_FLOOR_S
from text.core.structured_output import (
    bare_schema,
    constrainable_schema,
    record_unconstrained,
)
from text.core.telemetry import get_tracer
from text.models.provider import ProviderInfo
from text.models.requests import GenerateRequest, ProviderOverride
from text.models.stats import GenerationStats, build_generation_stats
from text.models.stream import StreamChunk
from text.models.usage import anthropic_usage_dict
from text.providers.base import CredentialPosture, require_model
from text.providers.clients import CLIENT_CACHE, client_key
from text.providers.pool import (
    connection_client_key_url,
    egress_refusals,
    guarded_http_client,
    is_guarded_connection,
    pooled_http_client,
    without_platform_identity,
)

if TYPE_CHECKING:
    from opentelemetry.trace import Tracer

logger = structlog.get_logger(__name__)

_PROVIDER_NAME = "anthropic"

# Anthropic Messages-API ``stop_reason`` → AD-1 ``StopReason``. The shared
# ``normalize_stop_reason`` table (stats.py) has no ``anthropic`` entry and
# defaults to the OpenAI wire (which only knows ``end_turn``/``max_tokens``), so
# the true native reason is preserved in ``stop_reason_raw`` while THIS map
# supplies the correct normalized value.
_ANTHROPIC_STOP: dict[str, str] = {
    "end_turn": "stop",
    "stop_sequence": "stop",
    "pause_turn": "stop",
    "max_tokens": "length",
    "tool_use": "tool_call",
    "refusal": "content_filter",
}

# TASK-1156 — the fallback tool for a schema `output_config.format` cannot take. The name is fixed
# because a template title is not a legal tool name. `auto` is the only choice that works on every
# model, and it does not promise a call, so the system prompt asks for one.
_STRUCTURED_TOOL_NAME = "structured_output"
_STRUCTURED_TOOL_INSTRUCTION = (
    f"Give your whole answer by calling the {_STRUCTURED_TOOL_NAME} tool exactly once."
)

# TASK-1156 — how the 400 for `thinking: {"type": "disabled"}` names itself, and the lowest setting
# it offers instead on the one model that has one.
_DISABLED_THINKING_REFUSED = "thinking.type.disabled"
_BETWEEN_TOOLS_OFFERED = "thinking.type.between_tools"


def _get_tracer() -> Tracer:
    return get_tracer(__name__)


class AnthropicProvider:
    """Anthropic provider using the anthropic Python SDK (``AsyncAnthropic``)."""

    credential_posture = CredentialPosture.BYOK

    # TASK-970 — verified against the pinned SDK (anthropic==0.122.0):
    # `message_create_params.thinking: ThinkingConfigParam` is a union of
    # Enabled / Disabled / Adaptive. OFF is `{"type": "disabled"}`; ON with no
    # named budget is `{"type": "adaptive"}` — the engine picks. The ONLY budget
    # the vendor accepts is `budget_tokens: int` (required, >= 1024), a token
    # COUNT rather than an effort rung, so a named effort is recorded rather than
    # translated into a number nobody chose.
    #
    # "On" cannot be silence here: on the older models an absent `thinking` block
    # means OFF. On Opus 5 and later it means adaptive, so neither silence nor
    # `disabled` means the same thing everywhere.
    #
    # TASK-1156 — OFF is still sent as `disabled`, and honoured wherever the model
    # takes it. A model that refuses it says so in a 400 and is retried once by
    # `_create`, without a list of model names here.
    reasoning_support = ReasoningSupport.NATIVE_OFF
    reasoning_parameter = "thinking"
    reasoning_effort_parameter = None

    def __init__(self) -> None:
        """No configuration. Anthropic is BYOK-only and Text holds no connection
        of its own: the credential (and any proxy base URL) arrive per request as
        a gateway-resolved ``ProviderOverride``.

        There is no client on this INSTANCE: clients live in the process-wide
        `CLIENT_CACHE`, keyed by `(provider, base_url, credential fingerprint)`,
        so two tenants still never share one while two requests on the same
        connection reuse one (B-2). Anthropic is also the adapter where reuse
        matters most beyond TLS: its prompt cache is byte-exact on the prefix
        (4.4), so a stable connection is part of keeping cache reads warm.
        """
        self._timeout_s = PROVIDER_TIMEOUT_FLOOR_S

    def apply_timeout(self, timeout_s: int) -> None:
        """Adopt the control-plane per-provider request timeout (see
        `services/runtime_limits.py`). Replaces ``TEXT_ANTHROPIC_TIMEOUT_S``."""
        self._timeout_s = timeout_s

    def _resolve_override(self, request: GenerateRequest) -> ProviderOverride | None:
        """The connection the gateway resolved for THIS request's provider."""
        return resolve_connection(request)

    def _client_for(self, request: GenerateRequest) -> AsyncAnthropic:
        """Connection-scoped, fail-closed client resolution. A MALFORMED override
        raises rather than degrading onto a process-wide credential, and a failed
        build is never cached. The key is NEVER logged."""
        override = self._resolve_override(request)
        if override is None:
            raise ProviderConnectionMissingError(
                "No Anthropic connection resolved. Anthropic is BYOK-only: "
                "configure a tenant Anthropic credential, or the platform "
                "(SYSTEM-tenant) connection, in the provider-connection plane. "
                "There is no env fallback.",
                provider=_PROVIDER_NAME,
            )
        secret = override.api_key.get_secret_value()
        guarded = is_guarded_connection(override)
        key = client_key(
            _PROVIDER_NAME,
            connection_client_key_url(override),
            secret,
        )
        try:
            return CLIENT_CACHE.get_or_create(
                key,
                lambda: without_platform_identity(
                    AsyncAnthropic(
                        api_key=secret,
                        base_url=override.base_url or None,
                        timeout=float(self._timeout_s),
                        max_retries=0,  # TASK-1150 OD-16: `/generate` is the one retry layer.
                        http_client=(
                            guarded_http_client(
                                _PROVIDER_NAME,
                                timeout_s=self._timeout_s,
                                allowed_private_hosts=override.allowed_private_hosts,
                            )
                            if guarded
                            else pooled_http_client(_PROVIDER_NAME, timeout_s=self._timeout_s)
                        ),
                    ),
                    tenant_funded=override.funding == "tenant",
                ),
            )
        except Exception as exc:  # noqa: BLE001 — never leak the key
            logger.warning(
                "anthropic.override_client_build_failed",
                provider=_PROVIDER_NAME,
                error=type(exc).__name__,
            )
            raise ProviderCredentialsError(
                "The configured Anthropic credential could not be used "
                f"({type(exc).__name__}). The request is refused rather than "
                "served on another tenant's or the platform's credential.",
                provider=_PROVIDER_NAME,
            ) from exc

    def _resolve_model(self, request: GenerateRequest) -> str | None:
        override = self._resolve_override(request)
        if override is not None and override.model:
            return override.model
        return request.model

    def _build_create_kwargs(self, request: GenerateRequest) -> dict[str, Any]:
        resolved = resolve_request_defaults(request)
        images = request.image_parts()
        content: str | list[dict[str, Any]]
        if images:
            # Anthropic's documented ordering: image blocks before the text
            # block they relate to.
            content = [
                {
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": image.media_type,
                        "data": image.data,
                    },
                }
                for image in images
            ]
            content.append({"type": "text", "text": request.prompt})
        else:
            content = request.prompt
        kwargs: dict[str, Any] = {
            "model": self._resolve_model(request),
            "max_tokens": resolved["max_tokens"],
            "messages": [{"role": "user", "content": content}],
        }
        if request.system_prompt:
            kwargs["system"] = request.system_prompt
        # TASK-1155 — DROPPED, logged. Current Claude models answer 400 to `temperature` and
        # `top_p`, and API version `2026-10-21` does on every model. There is no replacement.
        record_dropped_sampling(request, provider=_PROVIDER_NAME, model=kwargs["model"])
        # TASK-1001 OD-10 — DROPPED, logged. The Messages API has no repetition
        # penalty: the pinned SDK's `message_create_params` (anthropic==0.122.0)
        # declares no `frequency_penalty` / `presence_penalty` member, so
        # `messages.create` has no keyword to carry one.
        record_dropped_penalties(resolved, provider=_PROVIDER_NAME, model=kwargs["model"])
        self._apply_reasoning(kwargs, request)
        self._apply_output_format(kwargs, request)
        return kwargs

    def _apply_reasoning(self, kwargs: dict[str, Any], request: GenerateRequest) -> None:
        """Render the reasoning posture as the Messages API's ``thinking`` block."""
        posture = posture_to_render(request)
        if posture is None:
            return
        if not posture.enabled:
            kwargs["thinking"] = {"type": "disabled"}
            return
        kwargs["thinking"] = {"type": "adaptive"}
        if posture.effort is not None:
            record_unenforceable(
                provider=_PROVIDER_NAME,
                model=self._resolve_model(request) or "",
                posture=posture,
                reason=REASON_EFFORT_NOT_EXPRESSIBLE,
            )

    def _apply_output_format(self, kwargs: dict[str, Any], request: GenerateRequest) -> None:
        """Hold the answer to a ``json_schema`` through ``output_config.format`` when the schema
        allows it. This is the one constraint that works on every model and on both paths."""
        schema = bare_schema(request.response_format)
        if schema is None:
            return
        constrained = constrainable_schema(schema)
        if constrained is None:
            record_unconstrained(provider=_PROVIDER_NAME, model=kwargs["model"])
            return
        kwargs["output_config"] = {"format": {"type": "json_schema", "schema": constrained}}

    def _apply_structured_output(self, kwargs: dict[str, Any], request: GenerateRequest) -> bool:
        """Offer one tool for a schema ``output_config.format`` could not take, on ``generate`` only:
        a stream reads text deltas, so a tool answer there would arrive empty. Returns True when the
        tool was added, so the caller extracts its ``input`` instead of a text block."""
        schema = bare_schema(request.response_format)
        if schema is None or "output_config" in kwargs:
            return False
        kwargs["tools"] = [
            {
                "name": _STRUCTURED_TOOL_NAME,
                "description": "Structured output schema",
                "input_schema": schema,
            }
        ]
        kwargs["tool_choice"] = {"type": "auto", "disable_parallel_tool_use": True}
        system = kwargs.get("system")
        kwargs["system"] = (
            f"{system}\n\n{_STRUCTURED_TOOL_INSTRUCTION}"
            if system
            else _STRUCTURED_TOOL_INSTRUCTION
        )
        return True

    async def _create(self, request: GenerateRequest, kwargs: dict[str, Any]) -> Any:
        """``messages.create``, retried once when the model refuses ``disabled`` thinking.

        Any other 400 propagates, and so does a second refusal. Should the vendor reword this
        error, the request fails as it would without the retry.
        """
        try:
            with egress_refusals(_PROVIDER_NAME):
                return await self._client_for(request).messages.create(**kwargs)
        except BadRequestError as exc:
            if (
                kwargs.get("thinking") != {"type": "disabled"}
                or _DISABLED_THINKING_REFUSED not in exc.message
            ):
                raise
            between_tools = _BETWEEN_TOOLS_OFFERED in exc.message

        retry = {key: value for key, value in kwargs.items() if key != "thinking"}
        posture = posture_to_render(request)
        if between_tools:
            retry["thinking"] = {"type": "between_tools"}
        elif posture is not None:
            # Rule 3 of `core/reasoning.py`: OFF is never approximated onto a low effort.
            record_unenforceable(
                provider=_PROVIDER_NAME,
                model=kwargs["model"],
                posture=posture,
                reason=REASON_OFF_NOT_EXPRESSIBLE,
            )
        with egress_refusals(_PROVIDER_NAME):
            return await self._client_for(request).messages.create(**retry)

    @staticmethod
    def _extract(message: Any, tool_offered: bool) -> tuple[str, str]:
        """Return (content, reasoning) from a Messages-API response object."""
        text_parts: list[str] = []
        reasoning_parts: list[str] = []
        tool_input: dict[str, Any] | None = None
        for block in message.content or []:
            btype = getattr(block, "type", None)
            if btype == "text":
                text_parts.append(getattr(block, "text", "") or "")
            elif btype == "thinking":
                reasoning_parts.append(getattr(block, "thinking", "") or "")
            elif btype == "tool_use" and tool_input is None:
                tool_input = getattr(block, "input", None)
        if tool_offered and tool_input is not None:
            return json.dumps(tool_input), "".join(reasoning_parts)
        return "".join(text_parts), "".join(reasoning_parts)

    def _build_stats(
        self,
        *,
        model: str,
        raw_stop_reason: str | None,
        input_tokens: int,
        output_tokens: int,
        total_ms: int,
        ttft_ms: int | None = None,
        raw_usage: Any = None,
    ) -> GenerationStats:
        # Anthropic's ``input_tokens`` EXCLUDES the cache counts, so a usage blob
        # without ``cache_read_input_tokens`` / ``cache_creation_input_tokens``
        # under-reports the input total by the whole cached prefix. When the SDK
        # usage object is available it is preserved verbatim (TTL split included);
        # otherwise fall back to the two headline counts.
        native_usage = (
            anthropic_usage_dict(raw_usage)
            if raw_usage is not None
            else {"input_tokens": input_tokens, "output_tokens": output_tokens}
        )
        stats = build_generation_stats(
            provider=_PROVIDER_NAME,
            model=model,
            raw_stop_reason=raw_stop_reason,
            prompt_tokens=input_tokens,
            predicted_tokens=output_tokens,
            total_tokens=input_tokens + output_tokens,
            total_ms=total_ms,
            ttft_ms=ttft_ms,
            engine_native={
                "usage": native_usage,
                "stop_reason": raw_stop_reason,
            },
        )
        # Supply the correct normalized reason for the Anthropic vocabulary while
        # keeping the truthful native token in ``stop_reason_raw``.
        normalized = _ANTHROPIC_STOP.get((raw_stop_reason or "").lower())
        if normalized is not None:
            stats = stats.model_copy(update={"stop_reason": normalized})
        return stats

    async def generate(self, request: GenerateRequest) -> tuple[str, str, GenerationStats]:
        resolved = resolve_request_defaults(request)
        resolved_model = require_model(self._resolve_model(request), provider=_PROVIDER_NAME)
        with _get_tracer().start_as_current_span(
            "gen_ai.generate",
            attributes={
                "gen_ai.system": _PROVIDER_NAME,
                "gen_ai.request.model": resolved_model,
                "gen_ai.operation.name": "generate",
                "gen_ai.request.max_tokens": resolved["max_tokens"],
            },
        ) as span:
            kwargs = self._build_create_kwargs(request)
            tool_offered = self._apply_structured_output(kwargs, request)

            start = time.monotonic()
            message = await self._create(request, kwargs)
            total_ms = int((time.monotonic() - start) * 1000)

            content, reasoning = self._extract(message, tool_offered)
            usage_obj = getattr(message, "usage", None)
            input_tokens = getattr(usage_obj, "input_tokens", 0) or 0
            output_tokens = getattr(usage_obj, "output_tokens", 0) or 0
            raw_stop = getattr(message, "stop_reason", None)

            stats = self._build_stats(
                model=resolved_model,
                raw_stop_reason=raw_stop,
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                total_ms=total_ms,
                raw_usage=usage_obj,
            )
            span.set_attribute("gen_ai.usage.input_tokens", input_tokens)
            span.set_attribute("gen_ai.usage.output_tokens", output_tokens)
            span.set_attribute("gen_ai.response.finish_reason", raw_stop or "end_turn")
            return content, reasoning, stats

    async def generate_stream(self, request: GenerateRequest) -> AsyncIterator[StreamChunk]:
        resolved = resolve_request_defaults(request)
        resolved_model = require_model(self._resolve_model(request), provider=_PROVIDER_NAME)
        with _get_tracer().start_as_current_span(
            "gen_ai.generate_stream",
            attributes={
                "gen_ai.system": _PROVIDER_NAME,
                "gen_ai.request.model": resolved_model,
                "gen_ai.operation.name": "generate_stream",
                "gen_ai.request.max_tokens": resolved["max_tokens"],
            },
        ) as span:
            kwargs = self._build_create_kwargs(request)
            kwargs["stream"] = True

            # DRAIN to completion (AD-1): input tokens arrive on ``message_start``,
            # output tokens + stop_reason on ``message_delta``; accumulate both,
            # measure TTFT at the first text/thinking delta, then emit ONE
            # ``usage`` chunk followed by ``done``.
            start = time.monotonic()
            ttft_ms: int | None = None
            input_tokens = 0
            output_tokens = 0
            raw_stop: str | None = None
            # ``message_start`` carries the input + CACHE counts for the whole
            # request; ``message_delta`` only restates output. Keeping the start
            # usage as the base is what preserves the cache breakdown — deltas
            # would otherwise overwrite it with a cache-less object.
            stream_usage: dict[str, Any] | None = None

            stream = await self._create(request, kwargs)
            async for event in stream:
                etype = getattr(event, "type", None)
                if etype == "message_start":
                    usage = getattr(getattr(event, "message", None), "usage", None)
                    input_tokens = getattr(usage, "input_tokens", input_tokens) or input_tokens
                    if usage is not None:
                        stream_usage = anthropic_usage_dict(usage)
                elif etype == "content_block_delta":
                    delta = getattr(event, "delta", None)
                    dtype = getattr(delta, "type", None)
                    if dtype == "thinking_delta":
                        text = getattr(delta, "thinking", "") or ""
                        if text:
                            if ttft_ms is None:
                                ttft_ms = int((time.monotonic() - start) * 1000)
                            yield StreamChunk(type="reasoning", content=text)
                    elif dtype == "text_delta":
                        text = getattr(delta, "text", "") or ""
                        if text:
                            if ttft_ms is None:
                                ttft_ms = int((time.monotonic() - start) * 1000)
                            yield StreamChunk(type="chunk", content=text)
                elif etype == "message_delta":
                    usage = getattr(event, "usage", None)
                    # CUMULATIVE, not incremental — take the latest value, never
                    # accumulate. Summing the deltas multiplies the output count
                    # by the number of deltas.
                    output_tokens = getattr(usage, "output_tokens", output_tokens) or output_tokens
                    delta = getattr(event, "delta", None)
                    raw_stop = getattr(delta, "stop_reason", raw_stop)

            total_ms = int((time.monotonic() - start) * 1000)
            if stream_usage is not None:
                stream_usage["output_tokens"] = output_tokens
            stats = self._build_stats(
                model=resolved_model,
                raw_stop_reason=raw_stop,
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                total_ms=total_ms,
                ttft_ms=ttft_ms,
                raw_usage=stream_usage,
            )
            span.set_attribute("gen_ai.usage.input_tokens", input_tokens)
            span.set_attribute("gen_ai.usage.output_tokens", output_tokens)
            span.set_attribute("gen_ai.response.finish_reason", raw_stop or "end_turn")
            yield StreamChunk(type="usage", data=stats.model_dump())
            yield StreamChunk(type="done", data={"finish_reason": raw_stop or "end_turn"})

    async def health_check(self) -> bool:
        """Nothing to probe: the connection is per request, so there is no
        process-level endpoint to reach.

        Returns True — "no negative evidence" — deliberately. `PoolHealthTracker`
        acts only on a POSITIVELY known-unhealthy result
        (`services/pool_health.py`), so reporting False here would take a
        perfectly usable BYOK provider out of degrade routing for every tenant
        that carries its own working credential.
        """
        return True

    async def get_info(self) -> ProviderInfo:
        """Adapter capabilities only — no probe. See `OpenAIProvider.get_info`."""
        return ProviderInfo(
            name=_PROVIDER_NAME,
            display_name="Anthropic",
            status="unavailable",
            default_model="",
            models=[],
            supports_streaming=True,
            supports_vision=True,
        )
