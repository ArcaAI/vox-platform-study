"""Medical validation endpoints for Guardian service.

Fail posture — FAIL-CLOSED. A validation that never reached a verdict is **503** on
``/medical/validate`` and a per-element ``is_medical=false`` on the batch route; it is
never ``is_medical=true``. This matters concretely: ``apps/text`` gates every
``/generate`` on this endpoint with ``require_medical``, so the old
``is_medical=True  # Fail open on timeout`` shipped an unmoderated PHI prompt whenever
the guardian was slow. 503 rather than a 200 carrying ``is_medical=false`` because
``text`` maps a not-allowed 200 to a **422 content rejection** and a transport failure to
a retryable **503** — a timeout is the latter, and telling a clinician their note was
rejected on its content would be a lie.
"""

from __future__ import annotations

import time
from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field, model_validator

from guardrail.api.endpoints.screen import ScreenRegion
from guardrail.core.config import Settings
from guardrail.core.dependencies import (
    _provider_overrides,
    build_judge_window_plan,
    get_resolved_guardian_provider,
    get_settings,
    require_tenant_id,
    resolve_screen_policy,
)
from guardrail.core.errors import GuardrailUndeterminedError
from guardrail.core.logging import get_logger
from guardrail.core.metrics import record_screening_verdict
from guardrail.services.external_text_client import TextJudgeClient
from guardrail.services.judge_runner import (
    build_judge_runner_for_app,
    enabled_inbound_safety_lanes,
    judge_geometry,
)
from guardrail.services.medical_windows import judge_regions, judge_regions_combined

logger = get_logger(__name__)

router = APIRouter()

# The "guardian" is a DELEGATION, not an engine: guardrail owns the criteria, the
# confidence floor and the verdict shape; `apps/text` runs the model.
GuardianLike = TextJudgeClient


#: The connection blob a caller forwards for the DELEGATED judge (TASK-890).
#:
#: Guardrail hosts no engine: `/medical/validate` is answered by a judgement it
#: delegates to `apps/text`, and `apps/text` holds no endpoint or credential of
#: its own — every connection reaches it as `provider_overrides` the gateway
#: resolved. Guardrail is a PEER service with no gateway in front of it, so the
#: only path that blob has into the judge call is the caller's own request body.
#: Before this field existed the judge always posted without one and `text`
#: answered 503 `PROVIDER_CREDENTIALS_MISSING` on every guardrail-enabled
#: generation.
#:
#: OPAQUE in both directions: guardrail never decrypts it, never stores it and
#: never logs it — `core/dependencies._provider_overrides` lifts it off the parsed
#: body and the judge client forwards it VERBATIM. ABSENT is meaningful and must
#: stay absent: it is what makes the resolver fall back to the engine connection
#: it can read for itself (`core/tenant_config._judge_connection`).
_PROVIDER_OVERRIDES_FIELD = Field(
    None,
    description=(
        "Connection(s) the caller resolved for the delegated judge, forwarded "
        "verbatim to apps/text. Never inspected, stored or logged here."
    ),
)


class MedicalValidationRequest(BaseModel):
    """Request model for medical context validation."""

    text: str = Field(
        default="",
        description="Text to validate for medical context (legacy whole-text judge). "
        "Must be empty when `regions` is given.",
    )
    regions: list[ScreenRegion] | None = Field(
        default=None,
        description="TASK-1047 FC-5 / OD-5: content as regions, windowed by size (TASK-1059 "
        "C-1: small regions share a window, large ones are split) and judged on scope per "
        "window (cached per window).",
    )
    scope: Literal["context", "prompt"] = Field(
        default="context",
        description="TASK-1059 C-1 (regions only): `context` — runtime context items; the "
        "request is medical iff at least one judged region is. `prompt` — the pieces of a "
        "prompt being saved (build time); medical iff every window is.",
    )
    request_id: str | None = Field(None, description="Optional request ID for tracking")
    include_reasoning: bool = Field(False, description="Include reasoning in response")
    provider_overrides: dict[str, Any] | None = _PROVIDER_OVERRIDES_FIELD

    @model_validator(mode="after")
    def _regions_xor_text(self) -> MedicalValidationRequest:
        if self.regions is not None and self.text:
            raise ValueError("`text` must be empty when `regions` is given")
        return self


class RegionVerdict(BaseModel):
    """TASK-1059 C-1: the verdict of ONE request region (keys and scores only, never text)."""

    key: str
    is_medical: bool
    context_type: str
    confidence: float


class MedicalValidationResponse(BaseModel):
    """Response model for medical context validation."""

    is_medical: bool = Field(..., description="Whether the content is medical-related")
    confidence: float = Field(..., description="Confidence score (0.0-1.0)")
    context_type: str = Field(..., description="Type of context: clinical/administrative/general")
    reasoning: str | None = Field(None, description="Explanation of the validation result")
    matched_keywords: list[str] | None = Field(
        None, description="Medical keywords found (if using fallback)"
    )
    processing_time_ms: float = Field(..., description="Processing time in milliseconds")
    request_id: str = Field(..., description="Request ID for tracking")
    timestamp: str = Field(..., description="Validation timestamp")
    error: str | None = Field(None, description="Error message if validation failed")
    # Guardrail's OWN per-call LLM usage (``GuardrailCallStats``). Guardrail is a
    # peer service — TEXT posts to it directly, with no gateway in between — so
    # riding back on this response is the only path its token spend has to the
    # billing plane. ``None`` when no model was reached (disabled, error,
    # keyword fallback): a zero-token block would be indistinguishable from a
    # free call. Metered for COGS; never quota-blocked, never invoiced (D16).
    stats: dict[str, Any] | None = Field(
        None, description="Per-call LLM usage stats for this validation, when a model was invoked"
    )
    #: TASK-1047 FC-5: on a `regions` request, every region key that was windowed
    #: and judged, in the order sent. `null` on a legacy `text` request. A caller
    #: fails closed when a key it sent is missing (version-skew guard).
    screened_regions: list[str] | None = Field(
        default=None,
        description="Region keys covered — judged, or skipped as settings by `medicalJudgeConfigRegions` — (regions requests only), in order",
    )
    #: TASK-1059 C-1: one verdict per request region, in the order sent; `null` on a legacy
    #: `text` request. A packed region takes its window's verdict; a split region is medical if
    #: any (context) / every (prompt) window is. A skipped settings region is `is_medical: true`,
    #: `context_type: "skipped"` — covered, never judged, never excluded.
    region_verdicts: list[RegionVerdict] | None = Field(
        default=None,
        description="Per-region verdicts (regions requests only), in the order sent",
    )
    #: TASK-1131 AC-2: counts only, so a refusal can be explained without quoting the window.
    #: `null` on a legacy `text` request.
    windows: int | None = Field(default=None, description="Windows judged (regions requests only)")
    off_scope_windows: int | None = Field(
        default=None, description="Windows judged off scope (regions requests only)"
    )


class BatchMedicalValidationRequest(BaseModel):
    """Request model for batch medical validation."""

    texts: list[str] = Field(..., description="List of texts to validate")
    request_id: str | None = Field(None, description="Optional request ID for tracking")
    provider_overrides: dict[str, Any] | None = _PROVIDER_OVERRIDES_FIELD


def _stats_of(result: dict[str, Any]) -> dict[str, Any] | None:
    """Lift a provider's per-call usage stats off a validation result.

    Every guardian provider attaches ``stats`` when it actually invoked a model.
    A result without it (validation disabled, keyword fallback, an error path)
    yields ``None`` — reporting zeros there would tell the billing plane the call
    was free rather than that it never happened.
    """
    stats = result.get("stats") if isinstance(result, dict) else None
    return stats if isinstance(stats, dict) else None


@router.post("/medical/validate", response_model=MedicalValidationResponse)
async def validate_medical_context(
    request: MedicalValidationRequest,
    settings: Settings = Depends(get_settings),
    guardian_provider: GuardianLike = Depends(get_resolved_guardian_provider),
    # LAST and defaulted so in-process callers of the legacy shape keep working;
    # FastAPI injects it by annotation. Only the `regions` path reads it.
    http_request: Request = None,  # type: ignore[assignment]
) -> MedicalValidationResponse:
    """
    Validate if text contains medical context using the Guardian model.

    This is the primary endpoint for medical context validation.
    Use this before sending content to medical documentation services.

    Fails closed with 503 when no verdict could be computed (see the module docstring).

    ``provider_overrides`` does not appear in this signature and is not read here:
    the guardian is built by the dependency ABOVE the handler, so the connection
    has to reach it earlier than the parsed model does. It travels through
    `core/dependencies._provider_overrides`, which reads `request.state` first and
    the already-parsed body second (TASK-890). Declaring the field on the request
    model is still what makes it part of this route's CONTRACT rather than an
    undocumented key a caller has to know about.
    """
    start_time = time.monotonic()

    if request.regions is not None:
        return await _validate_regions(
            request, http_request, settings, guardian_provider, start_time
        )

    try:
        result = await guardian_provider.validate_medical_context(
            text=request.text,
            include_reasoning=request.include_reasoning,
        )
    except GuardrailUndeterminedError as exc:
        raise HTTPException(status_code=503, detail=exc.as_detail()) from exc
    except Exception as exc:
        # FAIL-CLOSED backstop. PHI-safe: the error TYPE only, never the validated text.
        logger.exception("guardrail.medical_validate.failed", error_type=type(exc).__name__)
        raise HTTPException(
            status_code=503,
            detail="medical validation failed — refusing to report 'is_medical'",
        ) from exc

    processing_time = (time.monotonic() - start_time) * 1000

    return MedicalValidationResponse(
        is_medical=result.get("is_medical", False),
        confidence=result.get("confidence", 0.0),
        context_type=result.get("context_type", "unknown"),
        reasoning=result.get("reasoning") if request.include_reasoning else None,
        matched_keywords=result.get("matched_keywords"),
        processing_time_ms=processing_time,
        request_id=request.request_id or f"med_val_{int(time.time() * 1000)}",
        timestamp=datetime.now(UTC).isoformat(),
        error=result.get("error"),
        stats=_stats_of(result),
    )


async def _validate_regions(
    request: MedicalValidationRequest,
    http_request: Request,
    settings: Settings,
    guardian_provider: GuardianLike,
    start_time: float,
) -> MedicalValidationResponse:
    """The OD-5 path: size-packed windows judged `on_scope`, cached, fail-CLOSED (503).

    TASK-1059 C-1: ``scope`` decides the request verdict (context: any judged region in scope;
    prompt: every window) and every region gets its own verdict. TASK-1050: with an inbound
    safety-judge lane enabled for the tenant, the medical lane is asked through the judge runner
    (its model row decides the protocol); with none enabled (the seeded default, OD-6) the medical
    judge runs directly. Either way the windows and the verdict rules are the same.

    TASK-1131 AC-5/AC-7: every outcome is counted, and a rendered verdict logs its windows, cache
    hits and per-stage milliseconds. Counts and timings only, never text.
    """
    regions = [(region.key, region.text) for region in request.regions or []]
    check = f"medical_scope_{request.scope}"
    try:
        tenant_id = require_tenant_id(http_request)
        app_state = http_request.app.state
        # Settings regions (the clinician's DNA texts) are screened elsewhere and never judged for
        # medical relevance (TASK-1047 V7, owner decision); the list is policy, not code.
        screen_policy = await resolve_screen_policy(app_state, tenant_id)
        skip = screen_policy.medical_judge_config_regions
        safety_lanes = await enabled_inbound_safety_lanes(app_state, tenant_id)
        if safety_lanes:
            counted: Any = await build_judge_runner_for_app(
                app_state, tenant_id, provider_overrides=await _provider_overrides(http_request)
            )
            judge_started = time.monotonic()
            result = await judge_regions_combined(
                counted,
                tenant_id,
                regions,
                skip=skip,
                geometry=judge_geometry(screen_policy, settings.judge.max_input_chars),
                scope=request.scope,
            )
        else:
            counted, geometry = await build_judge_window_plan(
                app_state, tenant_id, guardian_provider, settings
            )
            judge_started = time.monotonic()
            result = await judge_regions(
                guardian_provider,
                regions,
                runner=counted,
                geometry=geometry,
                scope=request.scope,
                skip=skip,
            )
        if not result["is_medical"] or result.get("off_scope_regions"):
            # Which regions were off scope — keys and counts only, never text (TASK-1047 V7).
            logger.info(
                "guardrail.medical_validate.off_scope",
                tenant_id=tenant_id,
                scope=request.scope,
                is_medical=bool(result["is_medical"]),
                regions=[key for key, _ in regions],
                off_scope_regions=result.get("off_scope_regions", []),
                off_scope_windows=result.get("off_scope_windows", 0),
                windows=result.get("windows", 0),
                context_type=result.get("context_type"),
            )
        finished = time.monotonic()
        logger.info(
            "guardrail.medical_validate.completed",
            tenant_id=tenant_id,
            scope=request.scope,
            is_medical=bool(result["is_medical"]),
            windows=result.get("windows", 0),
            off_scope_windows=result.get("off_scope_windows", 0),
            cache_hits=counted.cached_windows,
            cache_enabled=counted.cache_enabled,
            resolve_ms=round((judge_started - start_time) * 1000),
            judge_ms=round((finished - judge_started) * 1000),
            total_ms=round((finished - start_time) * 1000),
        )
        record_screening_verdict(check, "on_scope" if result["is_medical"] else "off_scope")
    except HTTPException:
        raise
    except GuardrailUndeterminedError as exc:
        logger.warning(
            "guardrail.medical_validate.undetermined",
            scope=request.scope,
            reason=exc.reason,
            total_ms=round((time.monotonic() - start_time) * 1000),
        )
        record_screening_verdict(check, "undetermined")
        raise HTTPException(status_code=503, detail=exc.as_detail()) from exc
    except Exception as exc:
        logger.exception("guardrail.medical_validate.regions_failed", error_type=type(exc).__name__)
        record_screening_verdict(check, "undetermined")
        raise HTTPException(
            status_code=503,
            detail="medical validation failed — refusing to report 'is_medical'",
        ) from exc

    return MedicalValidationResponse(
        is_medical=bool(result["is_medical"]),
        confidence=float(result["confidence"]),
        context_type=str(result["context_type"]),
        reasoning=result["reasoning"] if request.include_reasoning else None,
        matched_keywords=None,
        processing_time_ms=(time.monotonic() - start_time) * 1000,
        request_id=request.request_id or f"med_val_{int(time.time() * 1000)}",
        timestamp=datetime.now(UTC).isoformat(),
        error=None,
        stats=result["stats"],
        screened_regions=[key for key, _text in regions],
        region_verdicts=[RegionVerdict(**verdict) for verdict in result["region_verdicts"]],
        windows=result["windows"],
        off_scope_windows=result["off_scope_windows"],
    )


@router.post("/medical/validate/batch", response_model=list[MedicalValidationResponse])
async def validate_batch_medical_context(
    request: BatchMedicalValidationRequest,
    settings: Settings = Depends(get_settings),
    guardian_provider: GuardianLike = Depends(get_resolved_guardian_provider),
) -> list[MedicalValidationResponse]:
    """Validate multiple texts for medical context.

    Per-element fail-closed, for the same reason as ``/guardrail/analyze/batch``: a
    multiplex cannot collapse to one status code, so an unresolved element is
    ``is_medical=false`` rather than voiding the resolved ones.

    Same body-carried connection, same dependency, as the single route above — a
    batch judged on a different connection from a single call would be the kind of
    split the one delegation path exists to prevent.
    """
    start_time = time.monotonic()

    try:
        results = await guardian_provider.batch_validate(request.texts)
    except Exception as exc:
        logger.exception("guardrail.medical_validate_batch.failed", error_type=type(exc).__name__)
        raise HTTPException(
            status_code=503,
            detail="medical batch validation failed — refusing to report 'is_medical'",
        ) from exc

    processing_time = (time.monotonic() - start_time) * 1000
    per_item_ms = processing_time / len(request.texts) if request.texts else processing_time

    responses = []
    for i, result in enumerate(results):
        if isinstance(result, Exception):
            logger.error(
                "guardrail.medical_validate_batch.item_undetermined",
                error_type=type(result).__name__,
            )
            responses.append(
                MedicalValidationResponse(
                    is_medical=False,  # FAIL-CLOSED: no verdict is not "medical"
                    confidence=0.0,
                    context_type="unknown",
                    reasoning="Validation undetermined",
                    matched_keywords=None,
                    processing_time_ms=per_item_ms,
                    request_id=f"{request.request_id or 'batch'}_{i}",
                    timestamp=datetime.now(UTC).isoformat(),
                    error=type(result).__name__,
                    stats=None,
                )
            )
        else:
            responses.append(
                MedicalValidationResponse(
                    is_medical=result.get("is_medical", False),
                    confidence=result.get("confidence", 0.0),
                    context_type=result.get("context_type", "unknown"),
                    reasoning=result.get("reasoning"),
                    matched_keywords=result.get("matched_keywords"),
                    processing_time_ms=per_item_ms,
                    request_id=f"{request.request_id or 'batch'}_{i}",
                    timestamp=datetime.now(UTC).isoformat(),
                    error=result.get("error"),
                    stats=_stats_of(result),
                )
            )

    return responses


@router.get("/medical/config", response_model=dict[str, Any])
async def get_medical_validation_config(
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Report the medical-validation POLICY.

    Provider and model are deliberately absent: they are resolved per TENANT at
    request time from ``AiRoutingPolicy``, so there is no one answer to report from
    a process-wide config route.

    ``temperature`` and ``max_tokens`` left for the SAME reason in TASK-878 — they
    are now fail-CLOSED keys on the selected model row's ``_metadata.policy``, so
    they too have no process-wide answer. ``timeout_s`` left because it is served
    per process by the control plane (``guardrail.judge.timeoutSeconds``), and a
    snapshot read is an async call this synchronous report has no business making.
    Each is reported here as WHERE it resolves, which is what an operator asking
    this route actually needs.
    """
    judge = settings.judge
    return {
        "delegate": "text",
        "min_confidence": judge.min_confidence,
        "max_attempts": judge.max_attempts,
        "resolved_per_request": {
            "provider": "AiRoutingPolicy (tenant → SYSTEM)",
            "model": "AiRoutingPolicy (tenant → SYSTEM)",
            "temperature": "AiModel._metadata.policy.judgeTemperature (failMode: closed)",
            "max_tokens": "AiModel._metadata.policy.judgeMaxTokens (failMode: closed)",
            "timeout_s": "guardrail.judge.timeoutSeconds (global-kv, effective-config)",
        },
    }


@router.get("/medical/health", response_model=dict[str, Any])
async def medical_validation_health(
    guardian_provider: GuardianLike = Depends(get_resolved_guardian_provider),
) -> dict[str, Any]:
    """Check medical validation health — i.e. the delegation to ``apps/text``.

    Uses the RESOLVED guardian (so it reports the tenant's own selection and
    honours the same 428 / veto / fail-closed rules as the validate route)
    instead of a process-wide env-configured engine, which no longer exists.
    """
    health = await guardian_provider.health_check()

    return {
        "status": "healthy" if health.get("healthy") else "unhealthy",
        "timestamp": datetime.now(UTC).isoformat(),
        **health,
    }
