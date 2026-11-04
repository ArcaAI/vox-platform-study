"""Judge backends + the model-agnostic factory.

Three interchangeable backends, all selected via :class:`~harness.eval.config.JudgeConfig`:

* :class:`OpenAICompatJudgeClient` — LM Studio / vLLM / any OpenAI-compatible
  server (priority/default for a small ≤20B judge).
* :class:`AzureOpenAIJudgeClient` — Azure OpenAI (large judge).
* :class:`BedrockJudgeClient` — AWS Bedrock (large judge); ``boto3`` is imported
  lazily so selecting/constructing the client never requires it offline.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from functools import partial
from typing import Any, TypeVar, cast

from hope_runtime_models.egress import EgressBlocked, default_resolver
from hope_runtime_models.egress_transport import make_guarded_transport
from pydantic import SecretStr

from harness.core.llm_concurrency import call_with_timeout, get_llm_governor_config, limit_endpoint
from harness.eval.config import JudgeConfig, JudgeProvider
from harness.eval.jsonio import extract_last_object
from harness.eval.judge.attempts import metered_judge_call
from harness.eval.judge.base import JudgeClient, JudgeConnectionError, Messages


def _secret_value(value: object) -> str:
    """Read a secret whether it is a ``SecretStr`` or a plain string."""
    if isinstance(value, SecretStr):
        return value.get_secret_value()
    return str(value)


# ---------------------------------------------------------------------------
# generation-stats capture for the judge/sensor LLM
# clients. These call their OWN LLM endpoints (not Text), so they can't reuse
# Text's ``GenerationStats`` model (a separate uv package); instead they capture
# the equivalent native fields into an AD-1-shaped dict mirroring the Text
# ``stats`` field names, for Phase 2 trajectory ``LLM_CALL`` / ``GUARDRAIL``
# steps. Every builder is null-safe: a response that omits usage / finish
# reason must NEVER throw — counts fall back to zero and the stop reason to a
# null-safe normalized value.
# ---------------------------------------------------------------------------

# Per-wire raw→normalized stop-reason tables (subset mirroring text.models.stats
# for the wires these clients speak: OpenAI-compatible, Ollama, Bedrock converse).
_OPENAI_WIRE_STOP: dict[str, str] = {
    "stop": "stop",
    "eos": "stop",
    "end_turn": "stop",
    "length": "length",
    "max_tokens": "length",
    "content_filter": "content_filter",
    "tool_calls": "tool_call",
    "function_call": "tool_call",
}
_OLLAMA_STOP: dict[str, str] = {
    "stop": "stop",
    "length": "length",
    "load": "other",
    "unload": "other",
}
_BEDROCK_STOP: dict[str, str] = {
    "end_turn": "stop",
    "stop_sequence": "stop",
    "max_tokens": "length",
    "content_filtered": "content_filter",
    "guardrail_intervened": "content_filter",
    "tool_use": "tool_call",
}
_STOP_TABLES: dict[str, dict[str, str]] = {
    "lm-studio": _OPENAI_WIRE_STOP,
    "lmstudio": _OPENAI_WIRE_STOP,
    "openai_compat": _OPENAI_WIRE_STOP,
    "openai": _OPENAI_WIRE_STOP,
    "vllm": _OPENAI_WIRE_STOP,
    "azure": _OPENAI_WIRE_STOP,
    "azure-openai": _OPENAI_WIRE_STOP,
    "ollama": _OLLAMA_STOP,
    "bedrock": _BEDROCK_STOP,
    "llama-cpp": _OPENAI_WIRE_STOP,
}


def _normalize_stop_reason(provider: str, raw: str | None) -> str:
    """Map a provider-native finish/stop reason onto the AD-1 stop-reason set.

    Case-insensitive; an empty/unknown token normalizes to ``"other"`` so a novel
    engine reason never crashes the mapper.
    """
    if not raw:
        return "other"
    table = _STOP_TABLES.get((provider or "").lower(), _OPENAI_WIRE_STOP)
    return table.get(raw.strip().lower(), "other")


def build_llm_call_stats(
    *,
    provider: str,
    model: str,
    raw_stop_reason: str | None,
    prompt_tokens: int = 0,
    predicted_tokens: int = 0,
    total_tokens: int | None = None,
    total_ms: int = 0,
    ttft_ms: int | None = None,
    tokens_per_second: float | None = None,
    engine_native: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Assemble an AD-1-shaped stats dict from already-extracted native fields.

    Mirrors ``text.models.stats.GenerationStats`` field names. ``tokens_per_second``
    is used verbatim when the engine reports it; otherwise it is computed from client
    timing (predicted / decode-time), and left ``None`` when nothing can be divided.
    """
    prompt = int(prompt_tokens or 0)
    predicted = int(predicted_tokens or 0)
    total = int(total_tokens) if total_tokens is not None else prompt + predicted
    total_ms_int = int(total_ms or 0)

    tps = tokens_per_second
    if tps is None and predicted and total_ms_int > 0:
        decode_ms = (
            total_ms_int - ttft_ms
            if ttft_ms is not None and total_ms_int > ttft_ms
            else total_ms_int
        )
        if decode_ms > 0:
            tps = round(predicted / (decode_ms / 1000.0), 3)

    return {
        "stop_reason": _normalize_stop_reason(provider, raw_stop_reason),
        "stop_reason_raw": raw_stop_reason or "",
        "total_ms": total_ms_int,
        "ttft_ms": ttft_ms,
        "tokens_per_second": tps,
        "prompt_tokens": prompt,
        "predicted_tokens": predicted,
        "total_tokens": total,
        "provider": provider,
        "model": model,
        "engine_native": engine_native,
    }


def _openai_usage_dict(usage: Any) -> dict[str, Any] | None:
    """Coerce an OpenAI-wire ``usage`` (SDK object or dict) to a plain dict, null-safe."""
    if usage is None:
        return None
    if isinstance(usage, dict):
        return usage
    return {
        "prompt_tokens": getattr(usage, "prompt_tokens", 0),
        "completion_tokens": getattr(usage, "completion_tokens", 0),
        "total_tokens": getattr(usage, "total_tokens", None),
    }


def _stats_from_openai_response(
    resp: Any, *, provider: str, model: str, total_ms: int
) -> dict[str, Any]:
    """Build AD-1 stats from an OpenAI-wire chat-completion response (null-safe)."""
    usage = _openai_usage_dict(getattr(resp, "usage", None)) or {}
    choices = getattr(resp, "choices", None) or []
    finish_reason = getattr(choices[0], "finish_reason", None) if choices else None
    return build_llm_call_stats(
        provider=provider,
        model=getattr(resp, "model", None) or model,
        raw_stop_reason=finish_reason,
        prompt_tokens=usage.get("prompt_tokens", 0) or 0,
        predicted_tokens=usage.get("completion_tokens", 0) or 0,
        total_tokens=usage.get("total_tokens"),
        total_ms=total_ms,
    )


# Substrings that mark a *transient* backend failure worth retrying (a model
# engine that was terminated/unloaded under load and will JIT-reload, a dropped
# connection, a momentary 5xx/overload) — as opposed to a deterministic 4xx
# (bad request shape, auth) that would only fail again.
_TRANSIENT_MARKERS = (
    "terminated",
    "connection",
    "reset",
    "timeout",
    "timed out",
    "overloaded",
    "unavailable",
    # Rate limits: the OpenAI SDK already retries 429s honoring ``Retry-After`` (see
    # ``JudgeConfig.max_retries``); these markers add a belt-and-braces retry if one
    # still surfaces as an exception after the SDK budget is spent.
    "rate limit",
    "too many requests",
    "429",
    "503",
    "502",
    "500",
)


def _egress_refusal_in(exc: BaseException) -> EgressBlocked | None:
    """The guard's refusal behind ``exc``, if there is one: the SDK wraps whatever a transport
    raises into its own connection error."""
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        if isinstance(current, EgressBlocked):
            return current
        seen.add(id(current))
        current = current.__cause__ or current.__context__
    return None


def _is_transient(exc: Exception) -> bool:
    # The answer would be the same refusal: the SDK's "Connection error." is not an outage.
    if _egress_refusal_in(exc) is not None:
        return False
    # A per-call wall-clock timeout is a transient hang — retry within the
    # judge's budget before the sensor degrades (``asyncio.timeout`` can raise a bare
    # ``TimeoutError`` whose empty message marker-matching would otherwise miss).
    if isinstance(exc, TimeoutError):
        return True
    return any(marker in str(exc).lower() for marker in _TRANSIENT_MARKERS)


async def _create_with_retry(
    create_fn: Callable[..., Awaitable[Any]],
    kwargs: dict[str, Any],
    *,
    retries: int,
    backoff_s: float,
    base_url: str,
) -> Any:
    """Call ``create_fn(**kwargs)``, retrying transient failures with linear backoff.

    Each attempt runs under the shared per-endpoint concurrency governor
    (:func:`harness.core.llm_concurrency.limit_endpoint`, keyed by ``base_url``), so
    the inferential pass's concurrent judge calls never burst the LM Studio box past
    its admin-set cap — the slot is held only for the call itself, not the backoff.
    Each attempt is ALSO bounded by the per-call wall-clock timeout
    (``HARNESS_LLM_REQUEST_TIMEOUT_S``) so a hung judge call can't stall the whole pass;
    a timeout is transient and retried like any other transient backend failure.
    The backoff gives a crashed local model time to reload before the next attempt.
    Non-transient errors raise immediately; transient ones raise only once the
    retry budget is exhausted (the caller wraps that in ``JudgeConnectionError``).
    """
    request_timeout_s = get_llm_governor_config().request_timeout_s
    last_exc: Exception | None = None
    for attempt in range(retries + 1):
        try:
            async with limit_endpoint(base_url):
                return await call_with_timeout(partial(create_fn, **kwargs), request_timeout_s)
        except Exception as exc:  # noqa: BLE001 — re-raised below
            last_exc = exc
            if attempt < retries and _is_transient(exc):
                await asyncio.sleep(backoff_s * (attempt + 1))
                continue
            raise
    assert last_exc is not None  # pragma: no cover — loop always sets last_exc
    raise last_exc  # pragma: no cover — loop always returns or raises above


def _pick_answer_text(content: str, reasoning: str) -> str:
    """Choose the channel that actually carries the JSON answer.

    Reasoning model families split their output differently: gpt-oss puts the
    answer in ``content`` (reasoning separate); qwen3.5 can leave ``content`` empty
    with the answer in ``reasoning_content``; and gemma-4 may emit its COMPLETE JSON
    in ``reasoning_content`` while ``content`` holds only a *truncated* duplicate
    (finish_reason=length → an unbalanced ``{`` that no parser can recover).

    So prefer ``content`` only when it already contains a balanced JSON object;
    otherwise fall back to the reasoning text, then to whatever content exists.
    """
    if content.strip() and extract_last_object(content) is not None:
        return content
    if reasoning.strip():
        return reasoning
    return content


def _reasoning_extra_body(config: JudgeConfig) -> dict[str, Any]:
    """The `extra_body` a judge call carries: the generic passthrough + the governed posture.

    TASK-968. `reasoning_effort` is its own governed field (registry key
    `harness.judge.reasoningEffort`, in-code floor `minimal`), so it is set on EVERY call
    rather than only when an admin has written something. That is deliberate: the state being
    removed is "nobody decided and the engine reasons by default", and a client that omits the
    key silently re-enters it.

    The governed field WINS over a same-named key in `extra_body`. `extra_body` exists for the
    other engine knobs (`chat_template_kwargs`, say); it is no longer an env-settable surface
    and must not become a second way to say this one thing.

    Bedrock has no `extra_body` passthrough on `converse` and calls neither this nor the
    clients that use it.
    """
    merged: dict[str, Any] = dict(config.extra_body or {})
    merged["reasoning_effort"] = config.reasoning_effort
    return merged


# The engine's own reasoning OFF value (`harness.judge.reasoningEffort` floor, TASK-968).
_REASONING_OFF = "minimal"
# `json_response_format` values that mean "send no response_format constraint at all".
_UNCONSTRAINED_FORMATS = ("", "text", "none")


def _openai_compat_extra_body(config: JudgeConfig) -> dict[str, Any]:
    """`_reasoning_extra_body` plus the model-native template switch when reasoning is OFF.

    TASK-1107 F5. LM Studio ignores `reasoning_effort: minimal` for gemma and reasoned ~300
    tokens per groundedness verdict. `chat_template_kwargs.enable_thinking: false` is what a
    thinking model's own template reads; the note call (`apps/text` LM Studio provider) sends it
    IN ADDITION to the effort for the same reason, so this does too. An explicit
    `enable_thinking` in the generic passthrough is kept (nested dict copied, never mutated).
    Only the OpenAI-compatible client sends it: Azure has no chat-template passthrough.
    """
    merged = _reasoning_extra_body(config)
    if config.reasoning_effort == _REASONING_OFF:
        template_kwargs = dict(merged.get("chat_template_kwargs") or {})
        template_kwargs.setdefault("enable_thinking", False)
        merged["chat_template_kwargs"] = template_kwargs
    return merged


def _openai_compat_response_format(
    fmt: str | None, response_schema: dict[str, Any] | None
) -> dict[str, Any] | None:
    """The `response_format` of one json_mode call, or `None` to send none.

    `text` / `none` keep meaning "no constraint" (LM Studio refuses `json_object`, and the
    operator chose the tolerant parse). A per-call `response_schema` is sent as `json_schema`
    on any endpoint configured for structured output (`json_schema`, or `json_object` — every
    server that takes `json_object` takes a schema too). `json_schema` with no per-call schema
    sends nothing: a schema-less `{"type": "json_schema"}` is a request LM Studio refuses.
    """
    fmt = fmt or ""
    if fmt in _UNCONSTRAINED_FORMATS:
        return None
    if response_schema is not None:
        return {
            "type": "json_schema",
            "json_schema": {"name": "verdict", "strict": True, "schema": response_schema},
        }
    if fmt == "json_schema":
        return None
    return {"type": fmt}


@dataclass(frozen=True)
class TenantJudgeRow:
    """TASK-1150 — the judge's credential came from the tenant's own connection row.

    ``guarded`` says the row also named the endpoint, so the address is the tenant's choice and is
    judged per request. Without it the tenant's key goes to the platform's configured endpoint.
    """

    guarded: bool = False
    allowed_private_hosts: tuple[str, ...] = ()


_SdkClient = TypeVar("_SdkClient")

#: Client attributes the SDK fills from the process environment and sends on every call.
_ENV_IDENTITY_ATTRIBUTES = ("organization", "project", "_azure_ad_token")


def _without_platform_identity(client: _SdkClient, tenant_row: TenantJudgeRow | None) -> _SdkClient:
    """``client``, with nothing the SDK took from the platform's environment, for a tenant's row.

    AC-16; the rule and its reasons are `apps/text`'s ``pool.without_platform_identity``. The
    constructors cannot be told to skip the env (``None`` means "read it"), so it is removed after.
    An organization the judge's own config names is the platform's too, so it goes with them.
    """
    if tenant_row is not None:
        client._custom_headers = {}  # type: ignore[attr-defined]
        for name in _ENV_IDENTITY_ATTRIBUTES:
            if hasattr(client, name):
                setattr(client, name, None)
    return client


def _sdk_options(config: JudgeConfig, tenant_row: TenantJudgeRow | None) -> dict[str, Any]:
    """What differs in the SDK client for a tenant's row.

    One retry layer (OD-16): ``_create_with_retry`` owns it, so the SDK makes none of its own. A
    platform row keeps ``config.max_retries``, whose ``Retry-After`` handling it relies on.
    """
    if tenant_row is None:
        return {"max_retries": config.max_retries}
    options: dict[str, Any] = {"max_retries": 0}
    if tenant_row.guarded:
        # Imported here, like `openai`: both ship only with the `eval` extra, and the worker imports
        # this module at boot on a base install.
        import httpx2

        # `openai>=3` is built on httpx2. `trust_env` off: a proxy from the environment builds a
        # mount that wins over `transport=`, which would route around the guard.
        options["http_client"] = httpx2.AsyncClient(
            transport=make_guarded_transport(
                "httpx2", tenant_row.allowed_private_hosts, default_resolver
            ),
            timeout=config.timeout_s,
            follow_redirects=False,
            trust_env=False,
        )
    return options


class OpenAICompatJudgeClient:
    """Judge served by any OpenAI-compatible endpoint (LM Studio, vLLM, …)."""

    def __init__(self, config: JudgeConfig, *, tenant_row: TenantJudgeRow | None = None) -> None:
        from openai import AsyncOpenAI

        self._config = config
        self.model = config.model
        # AD-1 stats dict from the most recent ``complete`` call
        # (None until the first call), read by the Phase 2 trajectory ``LLM_CALL`` emitter.
        self.last_stats: dict[str, Any] | None = None
        oc = config.openai_compat
        self._client = _without_platform_identity(
            AsyncOpenAI(
                api_key=_secret_value(oc.api_key) or "not-needed",
                base_url=oc.base_url,
                organization=oc.organization,
                timeout=config.timeout_s,
                **_sdk_options(config, tenant_row),
            ),
            tenant_row,
        )

    @metered_judge_call
    async def complete(
        self,
        messages: Messages,
        *,
        json_mode: bool = False,
        temperature: float | None = None,
        seed: int | None = None,
        response_schema: dict[str, Any] | None = None,
        max_tokens: int | None = None,
    ) -> str:
        """``response_schema`` / ``max_tokens`` (TASK-1107) are per-call and optional: a
        one-field verdict asks for its own JSON schema and a short budget; every other caller
        omits both and its request is unchanged."""
        configured_max = self._config.max_tokens
        kwargs: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "temperature": self._config.temperature if temperature is None else temperature,
            "max_tokens": configured_max if max_tokens is None else min(max_tokens, configured_max),
        }
        effective_seed = seed if seed is not None else self._config.seed
        if effective_seed is not None:
            kwargs["seed"] = effective_seed
        if json_mode:
            response_format = _openai_compat_response_format(
                self._config.openai_compat.json_response_format, response_schema
            )
            if response_format is not None:
                kwargs["response_format"] = response_format
        # The engine reasoning posture, plus any generic passthrough (TASK-968). ALWAYS
        # sent: `reasoning_effort` is a governed field with an in-code floor of `minimal`,
        # so there is no path on which this client leaves reasoning to the engine's own
        # default — which is the state the directive removes. The governed field wins over
        # a same-named key in `extra_body`; that passthrough is for the OTHER engine knobs.
        # TASK-1107: reasoning OFF also carries `chat_template_kwargs.enable_thinking: false`.
        extra_body = _openai_compat_extra_body(self._config)
        if extra_body:
            kwargs["extra_body"] = extra_body
        started = time.monotonic()
        try:
            resp = await _create_with_retry(
                self._client.chat.completions.create,
                kwargs,
                retries=self._config.transient_retries,
                backoff_s=self._config.transient_retry_backoff_s,
                base_url=self._config.openai_compat.base_url,
            )
        except Exception as exc:  # transport/API failure (post-retry) → typed error
            raise JudgeConnectionError(f"openai_compat judge call failed: {exc}") from exc
        # capture the native usage/finish-reason stats for this call.
        self.last_stats = _stats_from_openai_response(
            resp,
            provider=str(self._config.provider),
            model=self.model,
            total_ms=int((time.monotonic() - started) * 1000),
        )
        # Reasoning models can leave ``content`` empty and strand the answer in
        # ``reasoning_content`` (qwen3.5/gemma-4) or ``reasoning`` (gpt-oss); fall
        # back to the reasoning text so the answer is never lost.
        msg = resp.choices[0].message
        content = msg.content or ""
        reasoning = getattr(msg, "reasoning_content", None) or getattr(msg, "reasoning", None) or ""
        return _pick_answer_text(content, reasoning)


class AzureOpenAIJudgeClient:
    """Judge served by Azure OpenAI (deployment-based routing)."""

    def __init__(self, config: JudgeConfig, *, tenant_row: TenantJudgeRow | None = None) -> None:
        from openai import AsyncAzureOpenAI

        self._config = config
        az = config.azure
        self.model = az.deployment or config.model
        # AD-1 stats dict from the most recent ``complete`` call.
        self.last_stats: dict[str, Any] | None = None
        self._client = _without_platform_identity(
            AsyncAzureOpenAI(
                api_key=_secret_value(az.api_key),
                azure_endpoint=az.endpoint,
                api_version=az.api_version,
                timeout=config.timeout_s,
                **_sdk_options(config, tenant_row),
            ),
            tenant_row,
        )

    @metered_judge_call
    async def complete(
        self,
        messages: Messages,
        *,
        json_mode: bool = False,
        temperature: float | None = None,
        seed: int | None = None,
    ) -> str:
        kwargs: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "temperature": self._config.temperature if temperature is None else temperature,
            "max_tokens": self._config.max_tokens,
        }
        effective_seed = seed if seed is not None else self._config.seed
        if effective_seed is not None:
            kwargs["seed"] = effective_seed
        if json_mode:
            kwargs["response_format"] = {"type": "json_object"}
        # The engine reasoning posture, plus any generic passthrough — see the
        # OpenAI-compatible client above (TASK-968).
        extra_body = _reasoning_extra_body(self._config)
        if extra_body:
            kwargs["extra_body"] = extra_body
        started = time.monotonic()
        try:
            resp = await _create_with_retry(
                self._client.chat.completions.create,
                kwargs,
                retries=self._config.transient_retries,
                backoff_s=self._config.transient_retry_backoff_s,
                base_url=self._config.azure.endpoint,
            )
        except Exception as exc:  # transport/API failure (post-retry) → typed error
            raise JudgeConnectionError(f"azure judge call failed: {exc}") from exc
        # capture the native usage/finish-reason stats for this call.
        self.last_stats = _stats_from_openai_response(
            resp,
            provider="azure",
            model=self.model,
            total_ms=int((time.monotonic() - started) * 1000),
        )
        # Same reasoning-aware fallback as the OpenAI-compatible client: prefer
        # ``content``, else the reasoning text (``reasoning_content`` / ``reasoning``).
        msg = resp.choices[0].message
        content = msg.content or ""
        reasoning = getattr(msg, "reasoning_content", None) or getattr(msg, "reasoning", None) or ""
        return _pick_answer_text(content, reasoning)


class BedrockJudgeClient:
    """Judge served by AWS Bedrock (``converse`` API; lazy ``boto3``)."""

    def __init__(self, config: JudgeConfig) -> None:
        self._config = config
        self.model = config.model
        self.region = config.bedrock.region
        self._runtime: Any = None  # boto3 client constructed lazily on first call
        # AD-1 stats dict from the most recent ``complete`` call.
        self.last_stats: dict[str, Any] | None = None

    def _client(self) -> Any:
        if self._runtime is None:
            import boto3

            self._runtime = boto3.client("bedrock-runtime", region_name=self.region)
        return self._runtime

    @metered_judge_call
    async def complete(
        self,
        messages: Messages,
        *,
        json_mode: bool = False,
        temperature: float | None = None,
        seed: int | None = None,  # Bedrock ``converse`` has no seed knob → ignored.
    ) -> str:
        import asyncio

        # The Bedrock ``converse`` API has no ``extra_body`` / reasoning-content split,
        # so ``config.extra_body`` and the reasoning fallback do not apply here.
        system = [{"text": m["content"]} for m in messages if m["role"] == "system"]
        conversation = [
            {"role": m["role"], "content": [{"text": m["content"]}]}
            for m in messages
            if m["role"] != "system"
        ]
        temp = self._config.temperature if temperature is None else temperature

        def _call() -> dict[str, Any]:
            response = self._client().converse(
                modelId=self.model,
                system=system,
                messages=conversation,
                inferenceConfig={
                    "temperature": temp,
                    "maxTokens": self._config.max_tokens,
                },
            )
            return cast("dict[str, Any]", response)

        started = time.monotonic()
        try:
            resp = await asyncio.to_thread(_call)
        except Exception as exc:
            raise JudgeConnectionError(f"bedrock judge call failed: {exc}") from exc
        # map the converse ``usage`` + ``stopReason`` into AD-1 stats.
        usage = resp.get("usage") or {}
        self.last_stats = build_llm_call_stats(
            provider="bedrock",
            model=self.model,
            raw_stop_reason=resp.get("stopReason"),
            prompt_tokens=usage.get("inputTokens", 0) or 0,
            predicted_tokens=usage.get("outputTokens", 0) or 0,
            total_tokens=usage.get("totalTokens"),
            total_ms=int((time.monotonic() - started) * 1000),
        )
        return cast(str, resp["output"]["message"]["content"][0]["text"])


def build_judge_client(
    config: JudgeConfig | None = None, *, tenant_row: TenantJudgeRow | None = None
) -> JudgeClient:
    """Construct the configured judge backend (fail-closed on bad config)."""
    if config is None:
        from harness.eval.config import get_judge_config

        config = get_judge_config()

    provider = config.provider
    # Ollama exposes an OpenAI-compatible ``/v1`` — it shares the openai_compat
    # client, gaining no vendor-specific transport of its own. The production
    # engines vLLM and llama.cpp also speak the OpenAI wire, so they route
    # through the same client (base_url points at the engine); native
    # stop-reason normalization is provider-aware (see ``_STOP_TABLES``:
    # ``ollama``, ``vllm`` and ``llama-cpp`` are all registered).
    if provider in (
        JudgeProvider.OPENAI_COMPAT,
        JudgeProvider.OLLAMA,
        JudgeProvider.VLLM,
        JudgeProvider.LLAMA_CPP,
    ):
        if not config.openai_compat.base_url:
            raise ValueError("openai_compat judge requires HARNESS_JUDGE_OPENAI_COMPAT_BASE_URL")
        return OpenAICompatJudgeClient(config, tenant_row=tenant_row)

    if provider == JudgeProvider.AZURE:
        az = config.azure
        if not az.endpoint:
            raise ValueError("azure judge requires HARNESS_JUDGE_AZURE_ENDPOINT")
        if not _secret_value(az.api_key):
            raise ValueError("azure judge requires HARNESS_JUDGE_AZURE_API_KEY")
        if not az.deployment:
            raise ValueError("azure judge requires HARNESS_JUDGE_AZURE_DEPLOYMENT")
        return AzureOpenAIJudgeClient(config, tenant_row=tenant_row)

    if provider == JudgeProvider.BEDROCK:
        if not config.model:
            raise ValueError("bedrock judge requires an explicit HARNESS_JUDGE_MODEL (model id)")
        return BedrockJudgeClient(config)

    raise ValueError(f"unknown judge provider: {provider!r}")
