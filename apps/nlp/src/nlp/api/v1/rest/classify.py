from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request

from nlp.api.model_selection import model_required
from nlp.api.tenant import TENANT_HEADER, assert_tenant_matches_header
from nlp.core.bounds import enforce_input_cap, get_bounds
from nlp.core.concurrency import ResizableSemaphore
from nlp.core.inference_attempts import metered_route
from nlp.core.logging import get_logger
from nlp.dependencies import (
    get_external_text_client,
    get_inference_bound,
    get_peer_call_bound,
    pinned_text_classifier,
    pinned_token_classifier,
)
from nlp.schemas.classification import (
    IntentClassificationRequest,
    IntentClassificationResponse,
    MultiLabelClassificationRequest,
    MultiLabelClassificationResponse,
    TextClassificationRequest,
    TextClassificationResponse,
    TokenClassificationRequest,
    TokenClassificationResponse,
    TopicClassificationRequest,
    TopicClassificationResponse,
)
from nlp.services.external_text_client import (
    ExternalTextClient,
    ExternalTextRejectedError,
    ExternalTextUnavailableError,
)
from nlp.services.gliner_token_classifier import ExtractorLabelsUnavailable
from nlp.services.label_validator import apply_label_validators
from nlp.services.model_cache import ModelUnavailableError
from nlp.services.ner_windowing import classify_tokens_windowed, needs_windowing, run_ner_pass

logger = get_logger(__name__)

router = APIRouter(prefix="/classify", tags=["NLP REST Classify"])


def _require_tenant(tenant_id: str | None, task: str, header_tenant: str | None) -> None:
    """refuse tenant-scoped work that arrives with no tenant.

    `X-Tenant-Id` is MANDATORY on every internal request carrying tenant-scoped
    work (owner directive 2026-08-16); on this surface the gateway injects it into
    the request BODY rather than a header (`apps/nlp` reads no inbound tenant
    header anywhere). Either way the rule is the same: an absent tenant is a defect
    in the CALLER, not something this service should paper over by delegating to
    `text` with no tenant — which would resolve the platform default provider and
    mis-attribute the spend, silently.

    428 (not 400) mirrors the gateway's `RequiresIfMatch` convention: a mandatory
    request precondition is missing. A header that CONTRADICTS the body is a
    different failure and is refused first, with 400.
    """
    assert_tenant_matches_header(tenant_id, header_tenant)
    if not (tenant_id or "").strip():
        logger.warning("nlp.tenant_header.missing", task=task)
        raise HTTPException(
            status_code=428,
            detail=(
                "tenant_id is required for tenant-scoped classification . "
                "The gateway must inject it; declare 'tenantless:<reason>' for "
                "genuinely tenant-less internal work."
            ),
        )


def _require_text_selection(
    provider: str | None,
    model: str | None,
    connection: dict[str, Any] | None,
    task: str,
) -> tuple[str, str, dict[str, Any]]:
    """TASK-1016 — the delegated generation's provider + model, or a named 503.

    `text` has no default provider or model, so a request the gateway sent without the pair
    can only be refused there (422). Refusing it HERE names the real cause — no selection for
    this tenant — instead of letting the client retry a request `text` will always reject.
    Never substituted: provider/model SELECTION is fail-closed platform-wide.

    The CONNECTION is required for the same reason: `text` reads only the
    `provider_overrides` entry the caller forwards, so a pair without one is a 503
    PROVIDER_CREDENTIALS_MISSING there.
    """
    resolved_provider = (provider or "").strip()
    resolved_model = (model or "").strip()
    if not resolved_provider or not resolved_model or not connection:
        logger.error(f"nlp.{task}.text_model_unselected")
        raise HTTPException(
            status_code=503,
            detail=f"{task.capitalize()} classification model not selected for this tenant",
        )
    return resolved_provider, resolved_model, connection


def _refusal_http_error(exc: ExternalTextRejectedError, task: str) -> HTTPException:
    """Map `text`'s deterministic refusal to an honest status (TASK-1016).

    422 is `text` refusing the CONTENT (e.g. a guardrail block) — the caller's request, so it
    stays 422 and names text's code. Any other 4xx means this service built a request `text`
    cannot accept (bad body, bad service token, wrong route): an integration defect, 502 —
    never passed through, since a 401 from a peer is not the end user's authentication failing.
    Neither is a 503: nothing about it is temporary.
    """
    code = exc.error_code or "unknown"
    if exc.status_code == 422:
        return HTTPException(
            status_code=422, detail=f"{task.capitalize()} classification refused by text ({code})"
        )
    return HTTPException(
        status_code=502,
        detail=f"{task.capitalize()} classification failed: text rejected the request ({code})",
    )


@router.post("/text", response_model=TextClassificationResponse)
@metered_route("classify.text")
async def classify_text(
    request: TextClassificationRequest,
    inference_bound: ResizableSemaphore = Depends(get_inference_bound),
) -> TextClassificationResponse:
    """
    Classify medical text into document categories

    Uses text classification model to categorize medical documents
    (clinical notes, discharge summaries, lab reports, etc.)
    """
    # model_name (gateway-injected AiModel.sourceUri) is required;
    # a missing/unloadable model fails closed with HTTP 503.
    enforce_input_cap("classify_text", request.text)
    if not request.model_name:
        raise model_required("text classification")

    try:
        async with pinned_text_classifier(request.model_name, request.model_path) as service:
            if not service.is_initialized:
                raise HTTPException(
                    status_code=503, detail="Text classification model not available"
                )

            # Bound concurrent inference. The semaphore wraps
            # only the model call, NOT the pin: waiting for capacity must not hold
            # the model-cache pin longer than necessary.
            async with inference_bound:
                result = await service.process(request)
            logger.info("nlp.classify.text_done", confidence=round(result.confidence, 3))
            return result
    except ModelUnavailableError as e:
        logger.error(
            "nlp.classify.text_model_unavailable", error_type=type(e).__name__, exc_info=True
        )
        raise HTTPException(
            status_code=503, detail="Text classification model not available"
        ) from e
    except HTTPException:
        raise
    except Exception as e:
        logger.error("nlp.classify.text_failed", error_type=type(e).__name__, exc_info=True)
        raise HTTPException(status_code=500, detail="Text classification failed") from e


@router.post("/text/multi-label", response_model=MultiLabelClassificationResponse)
@metered_route("classify.multi_label")
async def classify_text_multi_label(
    request: MultiLabelClassificationRequest,
    inference_bound: ResizableSemaphore = Depends(get_inference_bound),
) -> MultiLabelClassificationResponse:
    """
    Classify text against every label the model exposes, independently.

    Owner decision (2026-08-20, : `nlp.toxicity` is MULTI-LABEL
    toxic + threat + insult may all apply to the same utterance at once, so
    this route returns a per-label score for EVERY label plus the labels that
    clear `cls_threshold` (zero, one, or several), rather than one
    mutually-exclusive winner. Uses the SAME `pinned_text_classifier`/model
    cache as `/classify/text` — the model IS the taxonomy; nothing is
    invented here.
    """
    enforce_input_cap("classify_text_multi_label", request.text)
    # model_name (gateway-injected AiModel.sourceUri) is required;
    # a missing/unloadable model fails closed with HTTP 503 (unloadable) / 400
    # MODEL_REQUIRED (none named), mirroring /classify/text's posture exactly.
    if not request.model_name:
        raise model_required("text classification")

    try:
        async with pinned_text_classifier(request.model_name, request.model_path) as service:
            if not service.is_initialized:
                raise HTTPException(
                    status_code=503, detail="Text classification model not available"
                )

            async with inference_bound:
                result = await service.process_multi_label(request)
            logger.info(
                f"Multi-label classification produced {len(result.predicted_labels)} "
                f"label(s) at/above threshold {result.threshold:.2f}"
            )
            return result
    except ModelUnavailableError as e:
        logger.error(
            "nlp.classify.multi_label_model_unavailable",
            error_type=type(e).__name__,
            exc_info=True,
        )
        raise HTTPException(
            status_code=503, detail="Text classification model not available"
        ) from e
    except HTTPException:
        raise
    except Exception as e:
        logger.error("nlp.classify.multi_label_failed", error_type=type(e).__name__, exc_info=True)
        raise HTTPException(status_code=500, detail="Multi-label classification failed") from e


@router.post("/tokens", response_model=TokenClassificationResponse)
@metered_route("classify.tokens")
async def classify_tokens(
    request: TokenClassificationRequest,
    http_request: Request,
    inference_bound: ResizableSemaphore = Depends(get_inference_bound),
) -> TokenClassificationResponse:
    """
    Classify tokens and extract medical entities

    Uses token classification model to identify and extract medical entities
    with BIO tagging and confidence scores.
    """
    # model_name (gateway-injected AiModel.sourceUri) is required;
    # a missing/unloadable model fails closed with HTTP 503.
    # FC-8a (OD-10): this route windows long text server-side (callers send
    # whole transcripts); only above nlp.ner.maxRequestChars is it 413.
    bounds = get_bounds()
    # A text within maxInputChars is never refused, whatever maxRequestChars says.
    request_cap = max(bounds.ner_max_request_chars, bounds.max_input_chars)
    enforce_input_cap("classify_tokens", request.text, limit=request_cap)
    # TASK-1049 F10: windowed as soon as it is longer than ONE window, not only
    # above maxInputChars — otherwise nlp.ner.windowChars never bit below 8,192.
    windowed = needs_windowing(request.text)
    # The NER result cache is tenant-keyed; callers send X-Tenant-Id on this hop.
    tenant_id = http_request.headers.get(TENANT_HEADER)
    if not request.model_name:
        raise model_required("token classification")

    try:
        async with pinned_token_classifier(request.model_name, request.model_path) as service:
            if not service.is_initialized:
                raise HTTPException(
                    status_code=503, detail="Token classification model not available"
                )

            if windowed:
                # Each window takes the inference bound itself, one at a time.
                result = await classify_tokens_windowed(
                    service, request, inference_bound, tenant_id
                )
            else:
                # Bound concurrent inference (a cache hit takes no bound).
                result = await run_ner_pass(service, request, inference_bound, tenant_id)
            # After the windows merge: a cue may sit across a window edge. A new response,
            # so the cached pass keeps the model's raw spans.
            if request.apply_label_validators:
                result = apply_label_validators(request.text, result, request.clinical_taxonomy)
            logger.info("nlp.classify.tokens_done", entity_count=len(result.entities))
            return result
    except ExtractorLabelsUnavailable as e:
        # F14 — the MODEL loaded; the caller-resolved taxonomy it needs did not
        # arrive. Unserviceable, so 503 like every other fail-closed selection
        # gap on this router (`/guard/pii`, `/classify/topic`) — and the cause
        # stays legible instead of surfacing as a 500.
        logger.error(
            "nlp.classify.tokens_taxonomy_unavailable",
            error_type=type(e).__name__,
            exc_info=True,
        )
        raise HTTPException(
            status_code=503, detail="Token classification labels not configured for this model"
        ) from e
    except ModelUnavailableError as e:
        logger.error(
            "nlp.classify.tokens_model_unavailable",
            error_type=type(e).__name__,
            exc_info=True,
        )
        raise HTTPException(
            status_code=503, detail="Token classification model not available"
        ) from e
    except HTTPException:
        raise
    except Exception as e:
        logger.error("nlp.classify.tokens_failed", error_type=type(e).__name__, exc_info=True)
        raise HTTPException(status_code=500, detail="Token classification failed") from e


def _build_topic_prompt(text: str, topics: list[str]) -> str:
    topic_list = ", ".join(topics)
    return (
        f"Classify the following text into exactly ONE of these topics: {topic_list}.\n"
        "Respond with ONLY the topic label, exactly as given, and nothing else.\n\n"
        f"Text: {text}"
    )


def _build_intent_prompt(text: str, intents: list[str]) -> str:
    intent_list = ", ".join(intents)
    return (
        f"Classify the following text into exactly ONE of these intents: {intent_list}.\n"
        "Respond with ONLY the intent label, exactly as given, and nothing else.\n\n"
        f"Text: {text}"
    )


# TASK-957 F-7b — `response_model_exclude_none` so `llm_usage` /
# `llm_guardrail_usage` are OMITTED rather than sent as `null` when text reported none
# (the TASK-959 §10.2 wire convention). Safe on these two responses specifically: no other
# field on either of them is nullable, so nothing else changes shape.
@router.post("/topic", response_model=TopicClassificationResponse, response_model_exclude_none=True)
async def classify_topic(
    request: TopicClassificationRequest,
    http_request: Request,
    external_text_client: ExternalTextClient | None = Depends(get_external_text_client),
    # Owner decision (2026-08-20,: a DEDICATED peer-call
    # semaphore, never `inference_bound`. That bound protects local GPU/CPU
    # inference slots; this one protects apps/nlp's own outbound
    # concurrency/connection budget to `text` — two different resources, so a
    # sustained burst of topic/intent calls can no longer starve local
    # classification (or vice versa).
    peer_call_bound: ResizableSemaphore = Depends(get_peer_call_bound),
) -> TopicClassificationResponse:
    """
    Classify text into one of a tenant's configured topics.

    OPEN-taxonomy delegation to `text` : the topic list is
    gateway-injected from `TenantNlpTaskInstructions` — a missing/empty list
    fails closed with HTTP 503, mirroring `/classify/text`'s missing-model_name
    posture (there is no meaningful "classify into no topics" default).
    """
    if not request.instructions:
        raise HTTPException(
            status_code=503, detail="Topic instructions not configured for this tenant"
        )
    if external_text_client is None:
        raise HTTPException(status_code=503, detail="Topic classification is not available")

    # the gateway MUST inject `tenant_id`; topic/intent delegation is
    # per-tenant work (the instruction list is the tenant's own taxonomy), so an
    # absent tenant is a CALLER defect and is refused rather than silently
    # delegated to `text` with no tenant.
    _require_tenant(request.tenant_id, "topic", http_request.headers.get(TENANT_HEADER))
    provider, model, connection = _require_text_selection(
        request.text_provider, request.text_model, request.text_provider_overrides, "topic"
    )
    prompt = _build_topic_prompt(request.text, request.instructions)
    try:
        async with peer_call_bound:
            # TASK-957 F-7b — the delegated generation's OWN cost rides back with its label.
            # This route runs no local model, so that one LLM call (plus the guardrail call it
            # triggered) IS the cost of a topic classification, and it reached nobody before.
            generated = await external_text_client.generate_label_with_usage(
                prompt,
                tenant_id=str(request.tenant_id),
                provider=provider,
                model=model,
                provider_override=connection,
                deployment_kind=request.text_deployment_kind,
            )
        return TopicClassificationResponse(
            predicted_topic=generated.label,
            available_topics=request.instructions,
            llm_usage=generated.usage_detail,
            llm_guardrail_usage=generated.guardrail_usage,
        )
    except ExternalTextRejectedError as e:
        logger.warning(
            "nlp.classify.topic_upstream_rejected",
            status_code=e.status_code,
            error_code=e.error_code,
        )
        raise _refusal_http_error(e, "topic") from e
    except ExternalTextUnavailableError as e:
        logger.error(
            "nlp.classify.topic_upstream_unavailable", error_type=type(e).__name__, exc_info=True
        )
        raise HTTPException(status_code=503, detail="Topic classification is not available") from e
    except HTTPException:
        raise
    except Exception as e:
        logger.error("nlp.classify.topic_failed", error_type=type(e).__name__, exc_info=True)
        raise HTTPException(status_code=500, detail="Topic classification failed") from e


# See /topic above for why `response_model_exclude_none` is set.
@router.post(
    "/intent", response_model=IntentClassificationResponse, response_model_exclude_none=True
)
async def classify_intent(
    request: IntentClassificationRequest,
    http_request: Request,
    external_text_client: ExternalTextClient | None = Depends(get_external_text_client),
    # See /topic above — a DEDICATED peer-call semaphore, never `inference_bound`.
    peer_call_bound: ResizableSemaphore = Depends(get_peer_call_bound),
) -> IntentClassificationResponse:
    """
    Classify text into one of a tenant's configured intents.

    OPEN-taxonomy delegation to `text` : the intent list is
    gateway-injected from `TenantNlpTaskInstructions` — a missing/empty list
    fails closed with HTTP 503, mirroring `/classify/text`'s missing-model_name
    posture.
    """
    if not request.instructions:
        raise HTTPException(
            status_code=503, detail="Intent instructions not configured for this tenant"
        )
    if external_text_client is None:
        raise HTTPException(status_code=503, detail="Intent classification is not available")

    # see /topic above.
    _require_tenant(request.tenant_id, "intent", http_request.headers.get(TENANT_HEADER))
    provider, model, connection = _require_text_selection(
        request.text_provider, request.text_model, request.text_provider_overrides, "intent"
    )
    prompt = _build_intent_prompt(request.text, request.instructions)
    try:
        async with peer_call_bound:
            # See /topic above — the delegated generation's own cost rides back with its label.
            generated = await external_text_client.generate_label_with_usage(
                prompt,
                tenant_id=str(request.tenant_id),
                provider=provider,
                model=model,
                provider_override=connection,
                deployment_kind=request.text_deployment_kind,
            )
        return IntentClassificationResponse(
            predicted_intent=generated.label,
            available_intents=request.instructions,
            llm_usage=generated.usage_detail,
            llm_guardrail_usage=generated.guardrail_usage,
        )
    except ExternalTextRejectedError as e:
        logger.warning(
            "nlp.classify.intent_upstream_rejected",
            status_code=e.status_code,
            error_code=e.error_code,
        )
        raise _refusal_http_error(e, "intent") from e
    except ExternalTextUnavailableError as e:
        logger.error(
            "nlp.classify.intent_upstream_unavailable", error_type=type(e).__name__, exc_info=True
        )
        raise HTTPException(status_code=503, detail="Intent classification is not available") from e
    except HTTPException:
        raise
    except Exception as e:
        logger.error("nlp.classify.intent_failed", error_type=type(e).__name__, exc_info=True)
        raise HTTPException(status_code=500, detail="Intent classification failed") from e
