"""apps/nlp's peer-service client to `text`.

This is apps/nlp's FIRST outbound call to a peer AI service — every prior
`httpx` call site targets the gateway (`lifespan.py`'s fire-and-forget
self-registration, `core/effective_config.py`'s control-plane pull), never a
peer AI service directly. Mirrors `apps/text`'s `ExternalGuardrailClient`
class shape (constructor takes settings + an injected `httpx.AsyncClient`,
`X-Service-Token` attached, bounded retry with linear backoff) — used by
`nlp.topic`/`nlp.intent` to delegate open-taxonomy labeling to a real LLM
call via `text`'s `/generate` endpoint.

Fail posture DIFFERS from `ExternalGuardrailClient` deliberately: guardrail's
fail-closed return value (`allowed: False`) is a genuine SAFE DEFAULT for a
moderation verdict. There is no equivalent safe default for a generated
LABEL — silently returning an empty string or a guessed label would corrupt
the caller's response the exact way a `predicted_label` should never be
fabricated. So a sustained outage RAISES `ExternalTextUnavailableError`
(mapped to HTTP 503 by the calling endpoint), never returns a placeholder.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Any, TypeGuard

import httpx
from hope_obs import outbound_context_headers

from nlp.core.config import ExternalTextConfig
from nlp.core.logging import get_logger

logger = get_logger(__name__)

#: `text` mounts its routers under `/api/v1`; `base_url` is the fleet-wide bare ORIGIN
#: (`TEXT_URL`, the same value guardrail and harness append their `/api/v1/...` paths to).
#: TASK-1016: the former bare `/generate` 404'd on every call.
GENERATE_PATH = "/api/v1/generate"

#: Owner decision (2026-09-29, TASK-1016): open-taxonomy topic/intent labels are not clinical
#: content — a tenant's topics are things like `billing` and `appointments` — so `text`'s INPUT
#: medical-relevance gate must not refuse them (it answered 422 CONTENT_BLOCKED_NOT_MEDICAL for a
#: billing question). TASK-1035 OD-5: the exemption is NAMED — `medical_exempt: "internal"` — and
#: is the only way a caller skips that judge. It is not a tenant policy and switches nothing else
#: off: the inbound safety screen and the output gate always run.
MEDICAL_EXEMPT = "internal"


#: 4xx statuses that ARE transient — a timeout and a rate limit clear on their own, so they keep
#: the bounded retry. Every other 4xx is a deterministic refusal of this exact request.
_RETRYABLE_4XX = frozenset({408, 429})


#: `AiModel.deploymentKind` -> the locality `text` reads (TASK-1035 §5.0). The same mapping the
#: harness stamps (`harness/core/llm_egress.py`): only the platform's own hardware, or a tenant's
#: own endpoint, which the gateway elects as `SELF_HOSTED`, is local.
_LOCALITY_BY_DEPLOYMENT_KIND = {"SELF_HOSTED": "local", "CLOUD": "cloud", "BYOK": "cloud"}


def locality_of(deployment_kind: str | None) -> str | None:
    """``local`` / ``cloud`` for a known deployment kind, else ``None`` (no stamp)."""
    if not isinstance(deployment_kind, str):
        return None
    return _LOCALITY_BY_DEPLOYMENT_KIND.get(deployment_kind.strip().upper())


class ExternalTextUnavailableError(Exception):
    """Raised when `text` is unreachable after the bounded retry budget, or
    returns a response with no usable generated content."""


class ExternalTextRejectedError(Exception):
    """`text` REFUSED this request with a non-retryable 4xx (TASK-1016).

    Distinct from :class:`ExternalTextUnavailableError` because the fix is different: the same
    request would be refused again (a content-policy block, an invalid body, a bad service token),
    so it is attempted ONCE and never retried. ``error_code`` is text's machine-readable code
    (e.g. ``CONTENT_BLOCKED_NOT_MEDICAL``); text's free-text ``detail`` is deliberately not
    carried, so nothing prompt-derived can ride on the exception.
    """

    def __init__(self, status_code: int, error_code: str | None) -> None:
        super().__init__(
            f"text refused the request: HTTP {status_code} ({error_code or 'no code'})"
        )
        self.status_code = status_code
        self.error_code = error_code


@dataclass(frozen=True)
class GeneratedLabel:
    """One delegated generation: the label, and what it COST (TASK-957 F-7b).

    `nlp.topic` / `nlp.intent` run no local model — they spend a real LLM call
    on `apps/text`, which answers with the same `usage_detail` (and
    `guardrail_usage`) block every other TEXT caller bills from. This client
    read `content` and threw the rest away, so the only consumer of those two
    routes had nothing to record and the spend went unbilled.

    Both blocks are carried VERBATIM: the gateway already owns one parser for
    that wire shape, and a second interpretation here is a second place for the
    cache / reasoning split to be lost. `None` means the service reported none —
    a different fact from an empty block, and never collapsed into one.
    """

    label: str
    usage_detail: dict[str, Any] | None = None
    guardrail_usage: dict[str, Any] | None = None


class ExternalTextClient:
    """Calls the `text` service's `/generate` endpoint for open-taxonomy
    topic/intent labeling (`nlp.topic` / `nlp.intent`)."""

    def __init__(
        self,
        *,
        settings: ExternalTextConfig,
        http_client: httpx.AsyncClient,
        service_token: str | None = None,
    ) -> None:
        self.settings = settings
        self.http_client = http_client
        self.base_url = settings.base_url.rstrip("/")
        # Owner decision D-D (2026-08-17): the caller resolves the ONE shared
        # `INTERNAL_ACCESS_TOKEN` and passes it here. The legacy per-pair
        # `NLP_EXTERNAL_TEXT_SERVICE_TOKEN` fallback is gone
        # the migration it covered is complete, and a second accepted credential
        # is a second thing to rotate. `None` ⇒ no header, which is the
        # dev / hermetic-CI bypass the middleware already recognises.
        self._service_token = service_token or ""

    async def generate_label(
        self,
        prompt: str,
        system_prompt: str | None = None,
        *,
        tenant_id: str,
        provider: str,
        model: str,
        provider_override: dict[str, Any] | None = None,
        deployment_kind: str | None = None,
    ) -> str:
        """Post `prompt` to `text`'s `/generate` and return the generated
        label (the response's `content`, stripped). Raises
        `ExternalTextUnavailableError` when the retry budget is exhausted or
        the response carries no usable content — never guesses a label.

        The narrow accessor over :meth:`generate_label_with_usage`, kept for
        callers that have no billing plane to feed."""
        return (
            await self.generate_label_with_usage(
                prompt,
                system_prompt,
                tenant_id=tenant_id,
                provider=provider,
                model=model,
                provider_override=provider_override,
                deployment_kind=deployment_kind,
            )
        ).label

    async def generate_label_with_usage(
        self,
        prompt: str,
        system_prompt: str | None = None,
        *,
        tenant_id: str,
        provider: str,
        model: str,
        provider_override: dict[str, Any] | None = None,
        deployment_kind: str | None = None,
    ) -> GeneratedLabel:
        """The same call as :meth:`generate_label`, also returning what it cost
        (TASK-957 F-7b — see :class:`GeneratedLabel`).

        TASK-1016 — ``provider`` + ``model`` are the gateway-injected selection. `text` has no
        default for either (`/generate` answers 422), so a blank one raises HERE, before any
        call: retrying a request `text` can only refuse would just delay the same failure.

        ``provider_override`` is the gateway-resolved CONNECTION for ``provider`` (text holds no
        endpoint or credential of its own). It rides as ``provider_overrides[provider]`` for this
        one hop and is never logged.

        TASK-1188 — ``deployment_kind`` is the gateway-injected ``AiModel.deploymentKind`` of the
        elected row. It rides as ``provider_locality[provider]`` (:func:`locality_of`), so `text`
        decides egress and stamps the usage locality from the row; absent or unknown, no stamp is
        sent and `text` fails closed to cloud."""
        headers: dict[str, str] = {"Content-Type": "application/json"}
        if self._service_token:
            headers["X-Service-Token"] = self._service_token
        # MANDATORY, and keyword-only above so it cannot be forgotten.
        # `text` resolves the tenant's BYOK provider/credential from this header and
        # derives funding/cost_basis from whichever tier supplied it, so a
        # silently-omitted tenant mis-configures AND mis-bills the call. The former
        # `if tenant_id:` guard made exactly that outcome invisible.
        # Tenant-less internal work declares itself with a `tenantless:<reason>`
        # marker; a blank value is a caller defect and raises.
        resolved_tenant = (tenant_id or "").strip()
        if not resolved_tenant:
            raise ValueError(
                "external text generate_label requires a tenant_id : the "
                "gateway must inject it, or the caller must declare "
                "'tenantless:<reason>'. An absent tenant is a caller defect."
            )
        headers["X-Tenant-Id"] = resolved_tenant
        headers.update(outbound_context_headers())

        resolved_provider = (provider or "").strip()
        resolved_model = (model or "").strip()
        if not resolved_provider or not resolved_model:
            raise ValueError(
                "external text generate_label requires a provider and model : the "
                "gateway must inject the selection; text has no default for either."
            )

        body: dict[str, Any] = {
            "prompt": prompt,
            "stream": False,
            "provider": resolved_provider,
            "model": resolved_model,
            "medical_exempt": MEDICAL_EXEMPT,
        }
        if provider_override:
            body["provider_overrides"] = {resolved_provider: provider_override}
        locality = locality_of(deployment_kind)
        if locality is not None:
            body["provider_locality"] = {resolved_provider: locality}
        if system_prompt:
            body["system_prompt"] = system_prompt

        # Bounded retry, mirroring ExternalGuardrailClient: total tries =
        # max_retries + 1. A transient blip is absorbed; a sustained outage
        # exhausts the budget and raises below.
        attempts = self.settings.max_retries + 1
        last_error = ""
        last_exc: Exception | None = None
        for attempt in range(attempts):
            try:
                response = await self.http_client.post(
                    f"{self.base_url}{GENERATE_PATH}",
                    json=body,
                    headers=headers,
                    timeout=self.settings.timeout_s,
                )
                response.raise_for_status()
                payload = response.json()
                content = str(payload.get("content", "")).strip()
                if not content:
                    raise ExternalTextUnavailableError(
                        "text returned an empty generation — refusing to fabricate a label"
                    )
                return GeneratedLabel(
                    label=content,
                    usage_detail=_usage_block(payload.get("usage_detail")),
                    guardrail_usage=_usage_block(payload.get("guardrail_usage")),
                )
            except ExternalTextUnavailableError:
                raise
            except Exception as exc:
                if _is_refusal(exc):
                    error_code = _error_code(exc.response)
                    logger.warning(
                        "nlp.external_text.rejected",
                        status_code=exc.response.status_code,
                        error_code=error_code,
                        base_url=self.base_url,
                    )
                    raise ExternalTextRejectedError(exc.response.status_code, error_code) from exc
                last_error = type(exc).__name__
                last_exc = exc
                is_last = attempt + 1 >= attempts
                logger.warning(
                    "nlp.external_text.attempt_failed",
                    attempt=attempt + 1,
                    attempts=attempts,
                    error_type=type(exc).__name__,
                    base_url=self.base_url,
                    will_retry=not is_last,
                )
                if is_last:
                    break
                backoff_s = (self.settings.retry_backoff_ms / 1000.0) * (attempt + 1)
                if backoff_s > 0:
                    await asyncio.sleep(backoff_s)

        logger.error(
            "nlp.external_text.exhausted",
            attempts=attempts,
            error_type=last_error,
            base_url=self.base_url,
        )
        raise ExternalTextUnavailableError(
            f"text unreachable after {attempts} attempt(s): {last_error}"
        ) from last_exc


def _is_refusal(exc: Exception) -> TypeGuard[httpx.HTTPStatusError]:
    """A non-retryable 4xx: `text` refused THIS request, and would refuse it again."""
    if not isinstance(exc, httpx.HTTPStatusError):
        return False
    status = exc.response.status_code
    return 400 <= status < 500 and status not in _RETRYABLE_4XX


def _error_code(response: httpx.Response) -> str | None:
    """Text's machine-readable ``error_code``, or ``None``. Never the free-text ``detail``."""
    try:
        payload = response.json()
    except ValueError:
        return None
    code = payload.get("error_code") if isinstance(payload, dict) else None
    return code if isinstance(code, str) and code else None


def _usage_block(value: Any) -> dict[str, Any] | None:
    """A usage block, or `None` — never a scalar and never an empty dict.

    Shape-checked rather than trusted: this is an unvalidated peer response, and
    anything but an object here would eventually reach a
    `forbidNonWhitelisted` DTO on the gateway. An EMPTY object is dropped too —
    it would parse downstream as "measured, and it was nothing", which is not
    what a service that reported no usage said.
    """
    return value if isinstance(value, dict) and value else None
