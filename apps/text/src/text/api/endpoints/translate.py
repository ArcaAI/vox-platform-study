"""Translation endpoint — POST /api/v1/translate.

Text's ``translate`` capability. Resolves the named translate provider from the
registry, forwards the per-provider BYOK override (if any), and returns the
translations plus a courtesy input character count. Behind ``X-Service-Token``
(the global auth middleware), like every non-exempt Text route.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from hope_obs import bind_agent_slug

from text.core.dependencies import get_app_state, get_guardrail_client, get_translate_registry
from text.core.locality import resolve_locality
from text.core.logging import get_logger
from text.models.requests import item_refs_wire, region_items_wire
from text.models.responses import ErrorResponse
from text.models.translate import TranslateRequest, TranslateResponse
from text.services.egress import TRUST_DATA, prepare_text_egress, run_inbound_gate
from text.services.external_guardrail import ExternalGuardrailClient
from text.services.guardrail_notices import bind_guardrail_correlation
from text.services.output_gate import OutputRejectedError, gate_completion
from text.translation.base import TranslateProviderNotFoundError, TranslateProviderRegistry
from text.translation.sarvam import (
    SarvamCredentialError,
    SarvamModelError,
    SarvamTranslateError,
)

logger = get_logger(__name__)

router = APIRouter(tags=["translate"])


@router.post(
    "/translate",
    response_model=TranslateResponse,
    responses={
        200: {"model": TranslateResponse},
        404: {"model": ErrorResponse},
        422: {"model": ErrorResponse},
        502: {"model": ErrorResponse},
        503: {"model": ErrorResponse},
    },
)
async def translate(
    request_body: TranslateRequest,
    fastapi_request: Request,
    registry: TranslateProviderRegistry = Depends(get_translate_registry),
    guardrail_client: ExternalGuardrailClient | None = Depends(get_guardrail_client),
    app_state: Any = Depends(get_app_state),
    x_tenant_id: str | None = Header(default=None, alias="X-Tenant-Id"),
) -> TranslateResponse:
    # TASK-1050: correlation, locality (spans only off LOCAL, the redaction hold) and
    # region items, as on `/generate`. The texts are clinical input THIS service
    # turns into regions, so they are screened as DATA, never as an instruction (F3).
    bind_guardrail_correlation(fastapi_request.headers)
    bind_agent_slug(request_body.agent_slug)  # TASK-1179: log lines name the agent
    locality = resolve_locality(request_body.provider, request_body.provider_locality)
    region_items = region_items_wire(request_body.region_items)
    inbound = await run_inbound_gate(
        guardrail_client,
        segments=list(request_body.texts),
        prompt="\n\n".join(request_body.texts),
        system="absent",
        tenant_id=x_tenant_id,
        medical_exempt=request_body.medical_exempt,
        locality=locality,
        region_items=region_items,
        outside_trust=TRUST_DATA,
        caller="text.translate",
        agent_slug=request_body.agent_slug,
    )
    egress, outgoing = prepare_text_egress(
        list(request_body.texts),
        provider=request_body.provider,
        provider_locality=request_body.provider_locality,
        known_phi=request_body.known_phi,
        spans_by_segment=inbound.spans_by_segment,
        outcome=inbound.outcome,
        region_items=region_items,
    )

    try:
        provider = registry.get(request_body.provider)
    except TranslateProviderNotFoundError:
        raise HTTPException(
            status_code=404,
            detail=f"Translate provider '{request_body.provider}' not found",
        ) from None

    overrides = (request_body.provider_overrides or {}).get(request_body.provider)

    try:
        translations = await provider.translate(
            outgoing,
            source_language=request_body.source_language,
            target_language=request_body.target_language,
            overrides=overrides,
        )
    except (SarvamCredentialError, SarvamModelError) as exc:
        # No injected connection, or no resolved model selection. Both are a
        # platform-configuration gap an admin can close, so both are a retryable
        # 503 rather than a caller error — and neither is ever substituted for.
        raise HTTPException(
            status_code=503,
            detail=f"Translation unavailable: {exc}",
        ) from exc
    except SarvamTranslateError as exc:
        # Upstream auth/quota/transport/bad-response failure.
        raise HTTPException(
            status_code=502,
            detail=f"Translation failed: {exc}",
        ) from exc

    # The output screen sees the translations BEFORE re-identification, against
    # what the provider actually received (`pii_leak` per locality).
    try:
        await gate_completion(
            guardrail_client,
            completion="\n\n".join(translations),
            source_regions=egress.source_regions,
            tenant_id=x_tenant_id,
            tenant_policy=None,
            app_state=app_state,
            where="translate.post_receive_gate",
            locality=egress.locality,
            outcome=egress.guardrail,
            caller="text.translate",
            agent_slug=request_body.agent_slug,
            response_items=item_refs_wire(request_body.response_items),
            # The source texts are this call's prompt, as the provider received them.
            prompt_context="\n\n".join(outgoing),
        )
    except OutputRejectedError as rejected:
        egress.pii_leak_blocked = rejected.pii_leak
        egress.log("translate")
        raise rejected.as_text_error() from None
    translations = [egress.restore(text) for text in translations]
    egress.log("translate")

    # override model wins over the provider's configured model for reporting.
    resolved_model = (overrides.model if overrides and overrides.model else None) or getattr(
        provider, "model", None
    )

    return TranslateResponse(
        translations=translations,
        provider=request_body.provider,
        model=resolved_model,
        chars=sum(len(t) for t in request_body.texts),
        egress=egress.summary,
        guardrail_notices=list(egress.guardrail.notices),
        guardrail_evaluation_ids=list(egress.guardrail.evaluation_ids),
    )
